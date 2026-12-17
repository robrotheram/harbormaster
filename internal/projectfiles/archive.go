package projectfiles

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
)

// Work archives live outside the editable project file index. Write the
// manifest last so a retry can finish a partially uploaded artifact.
const maxArchiveBytes = 32 << 20

type manifest struct {
	Size   int
	Digest [32]byte
}

func putOnce(ctx context.Context, blobs Blobs, key string, data []byte) error {
	if err := blobs.Put(ctx, key, data); err != nil {
		prior, readErr := blobs.Get(ctx, key)
		if readErr != nil || !bytes.Equal(prior, data) {
			return err
		}
	}
	return nil
}

func SaveArchive(ctx context.Context, blobs Blobs, key string, data []byte) error {
	if blobs == nil || len(data) > maxArchiveBytes {
		return errors.New("work archive unavailable")
	}
	meta := manifest{len(data), sha256.Sum256(data)}
	for offset := 0; offset < len(data); offset += MaxBytes {
		if err := putOnce(ctx, blobs, fmt.Sprintf("%s/%x/%d", key, meta.Digest, offset), data[offset:min(offset+MaxBytes, len(data))]); err != nil {
			return err
		}
	}
	encoded, _ := json.Marshal(meta)
	return putOnce(ctx, blobs, key, encoded)
}

func ReadArchive(ctx context.Context, blobs Blobs, key string) ([]byte, error) {
	invalid := errors.New("work archive unavailable")
	if blobs == nil {
		return nil, invalid
	}
	encoded, err := blobs.Get(ctx, key)
	var meta manifest
	if err != nil || json.Unmarshal(encoded, &meta) != nil || meta.Size < 0 || meta.Size > maxArchiveBytes {
		return nil, invalid
	}
	data := make([]byte, 0, meta.Size)
	for offset := 0; offset < meta.Size; offset += MaxBytes {
		part, err := blobs.Get(ctx, fmt.Sprintf("%s/%x/%d", key, meta.Digest, offset))
		if err != nil || len(part) != min(MaxBytes, meta.Size-offset) {
			return nil, invalid
		}
		data = append(data, part...)
	}
	if sha256.Sum256(data) != meta.Digest {
		return nil, invalid
	}
	return data, nil
}
