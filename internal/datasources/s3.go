package datasources

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"strings"
	"time"

	"agent-workbench/internal/shared"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

var ErrObjectLimit = errors.New("object exceeds upload limit")

type s3Config struct {
	Bucket       string `json:"bucket"`
	Key          string `json:"key"`
	Region       string `json:"region"`
	AccessKey    string `json:"access_key"`
	SecretKey    string `json:"secret_key"`
	SessionToken string `json:"session_token"`
	Anonymous    bool   `json:"anonymous"`
	PathStyle    bool   `json:"path_style"`
	AllowHTTP    bool   `json:"allow_http"`
}

func (s s3Config) validCredentials() bool {
	if s.Anonymous {
		return s.AccessKey == "" && s.SecretKey == "" && s.SessionToken == ""
	}
	return s.AccessKey != "" && s.SecretKey != ""
}

func (s source) validS3() bool {
	return s.SQL == "" && s.Bucket != "" && !strings.ContainsAny(s.Bucket, "/:") && s.Region != "" && s.validCredentials() &&
		len(s.Key) <= 1024 && shared.AnalysisFilename(path.Base(s.Key)) && !strings.HasSuffix(s.Key, "/")
}

func (s source) object(ctx context.Context, consume func(string, io.Reader), transport *http.Transport) error {
	ctx, cancel := context.WithTimeout(ctx, shared.AnalysisUploadTimeout)
	defer cancel()
	obj, err := s.s3Client(transport).GetObject(ctx, &s3.GetObjectInput{Bucket: &s.Bucket, Key: &s.Key})
	if err != nil {
		return err
	}
	defer obj.Body.Close()
	if obj.ContentLength == nil || *obj.ContentLength < 0 || obj.ContentRange != nil {
		return errIncomplete
	}
	if *obj.ContentLength == 0 {
		return ErrEmpty
	}
	if *obj.ContentLength > shared.AnalysisUploadLimit {
		return ErrObjectLimit
	}
	consume(s.ID+strings.ToLower(path.Ext(s.Key)), io.LimitReader(obj.Body, shared.AnalysisUploadLimit+1))
	return nil
}

func (s source) s3Client(transport *http.Transport) *s3.Client {
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if transport != nil {
		client.Transport = transport
	}
	opts := s3.Options{
		Region: s.Region, UsePathStyle: s.PathStyle,
		Credentials: credentials.NewStaticCredentialsProvider(s.AccessKey, s.SecretKey, s.SessionToken),
		HTTPClient:  client,
	}
	if s.Anonymous {
		opts.Credentials = aws.AnonymousCredentials{}
	}
	if s.URL != "" {
		opts.BaseEndpoint = aws.String(s.URL)
	}
	return s3.New(opts)
}

// ObjectRead describes one conditional read of an object opened by DuckDB.
// The first request has no range and returns metadata only.
type ObjectRead struct {
	Offset int64  `json:"offset"`
	Length int64  `json:"length"`
	Size   int64  `json:"size"`
	ETag   string `json:"etag"`
}

func (r ObjectRead) Valid() bool {
	if r == (ObjectRead{}) {
		return true
	}
	return r.Size > 0 && r.Length > 0 && r.Length <= 8<<20 && r.Offset >= 0 && r.Offset <= r.Size-r.Length &&
		len(r.ETag) >= 3 && len(r.ETag) <= 256 && strings.HasPrefix(r.ETag, "\"") && strings.HasSuffix(r.ETag, "\"") && !strings.ContainsAny(r.ETag[1:len(r.ETag)-1], "\"\r\n")
}

type ObjectInfo struct {
	Size   int64  `json:"size"`
	ETag   string `json:"etag"`
	Format string `json:"format"`
}

var ErrObjectTarget = errors.New("invalid S3 target")

// ReadObject keeps project sources pinned to the operator-configured key and
// applies the same destination policy as imports to personal connections.
func (c *Catalog) ReadObject(ctx context.Context, project, id string, connection *Connection, key string, req ObjectRead) (ObjectInfo, []byte, error) {
	if c == nil || !req.Valid() {
		return ObjectInfo{}, nil, ErrObjectTarget
	}
	var s source
	var transport *http.Transport
	if connection != nil {
		var ok bool
		s, ok = connection.source("s3")
		s.Key = key
		if !ok || !s.validConfig() {
			return ObjectInfo{}, nil, ErrObjectTarget
		}
		var err error
		transport, err = personalTransport()
		if err != nil {
			return ObjectInfo{}, nil, err
		}
		defer transport.CloseIdleConnections()
	} else {
		for _, candidate := range c.sources {
			if candidate.Project == project && candidate.ID == id && candidate.Kind == "s3" && key == "" {
				s = candidate
				break
			}
		}
		if s.Kind == "" {
			return ObjectInfo{}, nil, ErrObjectTarget
		}
	}
	select {
	case c.slots <- struct{}{}:
		defer func() { <-c.slots }()
	default:
		return ObjectInfo{}, nil, ErrBusy
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	client := s.s3Client(transport)
	if req.Length == 0 {
		head, err := client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: &s.Bucket, Key: &s.Key})
		if err != nil {
			return ObjectInfo{}, nil, err
		}
		size := aws.ToInt64(head.ContentLength)
		if size == 0 {
			return ObjectInfo{}, nil, ErrEmpty
		}
		tag := aws.ToString(head.ETag)
		if !(ObjectRead{Length: 1, Size: size, ETag: tag}).Valid() {
			return ObjectInfo{}, nil, errIncomplete
		}
		return ObjectInfo{Size: size, ETag: tag, Format: strings.ToLower(path.Ext(s.Key)[1:])}, nil, nil
	}
	span := fmt.Sprintf("%d-%d", req.Offset, req.Offset+req.Length-1)
	object, err := client.GetObject(ctx, &s3.GetObjectInput{Bucket: &s.Bucket, Key: &s.Key, Range: aws.String("bytes=" + span), IfMatch: &req.ETag})
	if err != nil {
		return ObjectInfo{}, nil, err
	}
	defer object.Body.Close()
	// Reject endpoints that ignore Range, even if they return a successful status.
	if aws.ToString(object.ContentRange) != fmt.Sprintf("bytes %s/%d", span, req.Size) || aws.ToInt64(object.ContentLength) != req.Length || aws.ToString(object.ETag) != req.ETag {
		return ObjectInfo{}, nil, errIncomplete
	}
	buf := make([]byte, req.Length)
	if _, err = io.ReadFull(object.Body, buf); err != nil {
		return ObjectInfo{}, nil, err
	}
	return ObjectInfo{}, buf, nil
}
