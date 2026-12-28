package matrix

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"net/http"
	"net/url"
	"time"

	"agent-workbench/assistant/protocol"
	_ "github.com/jackc/pgx/v5/stdlib"
	"go.mau.fi/util/dbutil"
	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/crypto/cryptohelper"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

var errAuth = errors.New("Matrix authentication failed")
var errCrypto = errors.New("Matrix device setup failed")

type Config struct {
	DashboardURL                                                                     string
	resume                                                                           chan protocol.MatrixRequest
	Revision                                                                         int64
	Homeserver, BotID, AccessToken, PickleKey, DatabaseURL, ControlURL, ControlToken string
}

func noRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func origin(raw string, private bool) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http" && private
}

func runSync(ctx context.Context, c Config, ready chan struct{}) error {
	if !origin(c.Homeserver, false) || !origin(c.ControlURL, true) || !protocol.ValidMatrixUser(c.BotID) || c.AccessToken == "" || len(c.PickleKey) < 32 || len(c.ControlToken) < 32 || c.DatabaseURL == "" {
		return errors.New("invalid Matrix configuration")
	}
	client, err := mautrix.NewClient(c.Homeserver, id.UserID(c.BotID), c.AccessToken)
	if err != nil {
		return errors.New("invalid Matrix homeserver")
	}
	client.Client.CheckRedirect = noRedirect
	client.Client.Transport = matrixTransport()
	defer client.Client.CloseIdleConnections()
	check, cancelCheck := context.WithTimeout(ctx, 20*time.Second)
	who, err := client.Whoami(check)
	cancelCheck()
	if err != nil {
		var httpErr mautrix.HTTPError
		if errors.As(err, &httpErr) && (httpErr.IsStatus(401) || httpErr.IsStatus(403)) {
			return errAuth
		}
		return errors.New("Matrix homeserver unreachable")
	}
	if who.UserID != client.UserID || who.DeviceID == "" {
		return errAuth
	}
	client.DeviceID = who.DeviceID
	raw, err := sql.Open("pgx", c.DatabaseURL)
	if err != nil {
		return errors.New("cannot open Matrix store")
	}
	defer raw.Close()
	db, err := dbutil.NewWithDB(raw, "postgres")
	if err != nil {
		return errors.New("cannot initialise Matrix store")
	}
	// Only one sync process can use the saved device at a time.
	lock, err := raw.Conn(ctx)
	if err != nil {
		return errors.New("cannot connect to Matrix store")
	}
	defer lock.Close()
	var acquired bool
	if err = lock.QueryRowContext(ctx, "SELECT pg_try_advisory_lock(1729338048)").Scan(&acquired); err != nil || !acquired {
		return errors.New("cannot acquire Matrix device lock")
	}
	helper, err := cryptohelper.NewCryptoHelper(client, []byte(c.PickleKey), db)
	if err != nil {
		return errors.New("cannot configure Matrix encryption")
	}
	helper.DBAccountID = c.Homeserver + "/" + c.BotID + "/" + string(client.DeviceID)
	client.Crypto = helper
	if err = helper.Init(ctx); err != nil {
		return errCrypto
	}
	b := bot{dashboard: c.DashboardURL, revision: c.Revision, client: client, control: controlClient(c.ControlURL, c.ControlToken)}
	syncer := client.Syncer.(*mautrix.DefaultSyncer)
	syncer.OnSync(func(context.Context, *mautrix.RespSync, string) bool {
		if ready != nil {
			close(ready)
			ready = nil
		}
		return true
	})
	syncer.OnEventType(event.StateMember, b.invite)
	syncer.OnEventType(event.EventMessage, b.message)
	ctx, cancel := context.WithCancel(ctx)
	drained := make(chan struct{})
	defer func() { cancel(); <-drained }()
	go func() {
		defer close(drained)
		for {
			select {
			case <-ctx.Done():
				return
			case q := <-c.resume:
				b.answer(ctx, q)
			}
		}
	}()
	go func() {
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if lock.PingContext(ctx) != nil {
					cancel()
					return
				}
			}
		}
	}()
	log.Print("Matrix encrypted sync started")
	if err = client.SyncWithContext(ctx); err != nil {
		return errors.New("Matrix sync stopped")
	}
	return nil
}
