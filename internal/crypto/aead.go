package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
)

type Box struct {
	aead    cipher.AEAD
	hmacKey []byte
}

func NewBox(encodedKey string) (*Box, error) {
	key, err := decodeKey(encodedKey)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("create cipher: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("create gcm: %w", err)
	}
	h := sha256.Sum256(append(append([]byte(nil), key...), []byte("nyagallery-hmac-v1")...))
	return &Box{aead: aead, hmacKey: h[:]}, nil
}

func decodeKey(value string) ([]byte, error) {
	if raw, err := base64.RawURLEncoding.DecodeString(value); err == nil && len(raw) == 32 {
		return raw, nil
	}
	if raw, err := base64.StdEncoding.DecodeString(value); err == nil && len(raw) == 32 {
		return raw, nil
	}
	if raw, err := hex.DecodeString(value); err == nil && len(raw) == 32 {
		return raw, nil
	}
	if len(value) == 32 {
		return []byte(value), nil
	}
	return nil, errors.New("invalid master key format: expected 32 raw bytes, or a base64, base64url, or hex encoded 32-byte key")
}

func (b *Box) Encrypt(plaintext, additionalData []byte) (ciphertext, nonce []byte, err error) {
	nonce = make([]byte, b.aead.NonceSize())
	if _, err = io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, nil, fmt.Errorf("create nonce: %w", err)
	}
	return b.aead.Seal(nil, nonce, plaintext, additionalData), nonce, nil
}

func (b *Box) Decrypt(ciphertext, nonce, additionalData []byte) ([]byte, error) {
	plaintext, err := b.aead.Open(nil, nonce, ciphertext, additionalData)
	if err != nil {
		return nil, errors.New("encrypted value authentication failed")
	}
	return plaintext, nil
}

func (b *Box) Digest(parts ...[]byte) []byte {
	h := hmac.New(sha256.New, b.hmacKey)
	for _, part := range parts {
		_, _ = h.Write(part)
		_, _ = h.Write([]byte{0})
	}
	return h.Sum(nil)
}

func (b *Box) DigestHex(parts ...[]byte) string {
	return hex.EncodeToString(b.Digest(parts...))
}

func RandomToken(bytes int) (string, error) {
	raw := make([]byte, bytes)
	if _, err := io.ReadFull(rand.Reader, raw); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}
