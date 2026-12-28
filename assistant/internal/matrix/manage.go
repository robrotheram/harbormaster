package matrix

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"syscall"
	"time"

	"agent-workbench/assistant/protocol"
)

// Check the resolved socket destination, including on reconnect after DNS
// changes. The bot cannot send a token to another container or the host.
func publicSocket(_, address string, _ syscall.RawConn) error {
	addr, err := netip.ParseAddrPort(address)
	if err != nil {
		return err
	}
	ip := addr.Addr().Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || netip.MustParsePrefix("100.64.0.0/10").Contains(ip) || (ip.Is6() && !netip.MustParsePrefix("2000::/3").Contains(ip)) {
		return errors.New("private Matrix destination")
	}
	return nil
}

func matrixTransport() *http.Transport {
	d := net.Dialer{Timeout: 10 * time.Second, Control: publicSocket}
	return &http.Transport{DialContext: d.DialContext, TLSHandshakeTimeout: 10 * time.Second, IdleConnTimeout: time.Minute}
}

func poll(ctx context.Context, client *http.Client, c Config, report protocol.MatrixReport) (protocol.MatrixConfig, error) {
	var out protocol.MatrixConfig
	data, err := json.Marshal(report)
	if err != nil {
		return out, err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", c.ControlURL+protocol.MatrixConfigPath, bytes.NewReader(data))
	if err != nil {
		return out, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.ControlToken)
	resp, err := client.Do(req)
	if err != nil {
		return out, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return out, errors.New("Matrix settings unavailable")
	}
	err = json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&out)
	return out, err
}

func Manage(ctx context.Context, c Config) error {
	if !origin(c.ControlURL, true) || len(c.ControlToken) < 32 || len(c.PickleKey) < 32 || c.DatabaseURL == "" {
		return errors.New("invalid Matrix service configuration")
	}
	client := &http.Client{Timeout: 8 * time.Second, CheckRedirect: noRedirect, Transport: &http.Transport{IdleConnTimeout: time.Minute}}
	defer client.CloseIdleConnections()
	report := protocol.MatrixReport{Revision: -1, Status: "idle"}
	var stop context.CancelFunc
	var done chan error
	var ready chan struct{}
	var retry <-chan time.Time
	shutdown := func() {
		if done != nil {
			stop()
			<-done
		}
		done, ready, retry = nil, nil, nil
	}
	defer shutdown()
	start := func() {
		var run context.Context
		run, stop = context.WithCancel(ctx)
		report.Status = "connecting"
		done = make(chan error, 1)
		ready = make(chan struct{})
		c.resume = make(chan protocol.MatrixRequest, 8)
		go func(cfg Config, ready chan struct{}, done chan error) { done <- runSync(run, cfg, ready) }(c, ready, done)
	}
	tick := time.NewTimer(0)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
			next, err := poll(ctx, client, c, report)
			tick.Reset(4 * time.Second)
			if err != nil {
				continue
			}
			report.Login = nil
			if next.Login != nil {
				report.Login = loginDevice(ctx, *next.Login, matrixTransport())
				tick.Reset(0)
				continue
			}
			if next.Revision == report.Revision {
				if next.Resume != nil && done != nil {
					select {
					case c.resume <- *next.Resume:
					default:
						log.Print("Matrix reply queue full")
					}
				}
				continue
			}
			shutdown()
			c.Homeserver, c.BotID, c.AccessToken, c.Revision = next.Homeserver, next.Bot, next.Token, next.Revision
			report = protocol.MatrixReport{Revision: c.Revision, Status: "idle"}
			if c.BotID != "" {
				start()
			} else {
				log.Print("Matrix waiting for dashboard setup")
			}
			tick.Reset(0)
		case <-ready:
			ready = nil
			report.Status = "connected"
			tick.Reset(0)
		case err := <-done:
			stop()
			done, ready = nil, nil
			report.Status = "unreachable"
			if errors.Is(err, errAuth) {
				report.Status = "authentication"
			}
			if errors.Is(err, errCrypto) {
				report.Status = "encryption"
			}
			if ctx.Err() == nil {
				log.Print("Matrix sync unavailable: ", report.Status)
			}
			retry = time.After(time.Minute)
			tick.Reset(0)
		case <-retry:
			retry = nil
			start()
		}
	}
}
