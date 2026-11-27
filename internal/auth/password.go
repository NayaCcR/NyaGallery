package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"regexp"
	"strings"

	"golang.org/x/crypto/argon2"
)

const (
	argonMemory      = 64 * 1024
	argonIterations  = 3
	argonParallelism = 2
	saltLength       = 16
	keyLength        = 32

	MinPasswordLength = 8
	MaxPasswordLength = 512
	MinUsernameLength = 3
	MaxUsernameLength = 64
)

var usernamePattern = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

func ValidateUsername(username string) (string, error) {
	u := strings.TrimSpace(username)
	if len(u) < MinUsernameLength {
		return "", fmt.Errorf("username must be at least %d characters", MinUsernameLength)
	}
	if len(u) > MaxUsernameLength {
		return "", fmt.Errorf("username must be at most %d characters", MaxUsernameLength)
	}
	if !usernamePattern.MatchString(u) {
		return "", errors.New("username may only contain letters, digits, dot, underscore or hyphen")
	}
	if strings.EqualFold(u, "guest") {
		return "", errors.New("username 'guest' is reserved")
	}
	return u, nil
}

func ValidatePassword(password string) error {
	if len(password) < MinPasswordLength {
		return fmt.Errorf("password must be at least %d characters", MinPasswordLength)
	}
	if len(password) > MaxPasswordLength {
		return fmt.Errorf("password must be at most %d characters", MaxPasswordLength)
	}
	return nil
}

func HashPassword(password string) (string, error) {
	if err := ValidatePassword(password); err != nil {
		return "", err
	}
	salt := make([]byte, saltLength)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	hash := argon2.IDKey([]byte(password), salt, argonIterations, argonMemory, argonParallelism, keyLength)
	return fmt.Sprintf(
		"$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		argonMemory,
		argonIterations,
		argonParallelism,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(hash),
	), nil
}

func VerifyPassword(encoded, password string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var memory uint32
	var iterations uint32
	var parallelism uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &memory, &iterations, &parallelism); err != nil {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false
	}
	want, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil {
		return false
	}
	got := argon2.IDKey([]byte(password), salt, iterations, memory, parallelism, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1
}

const (
	pwUpper   = "ABCDEFGHJKLMNPQRSTUVWXYZ"
	pwLower   = "abcdefghijkmnopqrstuvwxyz"
	pwDigits  = "23456789"
	pwSymbols = "!@#$%&*-_"
	pwAll     = pwUpper + pwLower + pwDigits + pwSymbols
)

func randomCharFrom(alphabet string) (byte, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(int64(len(alphabet))))
	if err != nil {
		return 0, err
	}
	return alphabet[n.Int64()], nil
}

// GenerateInitialPassword creates a strong, unambiguous random password containing
// uppercase, lowercase, digits, and symbols (default 16 chars).
func GenerateInitialPassword(length int) (string, error) {
	if length < 12 {
		length = 16
	}
	buf := make([]byte, length)
	required := []string{pwUpper, pwLower, pwDigits, pwSymbols}
	for i, alpha := range required {
		ch, err := randomCharFrom(alpha)
		if err != nil {
			return "", err
		}
		buf[i] = ch
	}
	for i := len(required); i < length; i++ {
		ch, err := randomCharFrom(pwAll)
		if err != nil {
			return "", err
		}
		buf[i] = ch
	}
	// Fisher-Yates shuffle with crypto/rand.
	for i := length - 1; i > 0; i-- {
		jBig, err := rand.Int(rand.Reader, big.NewInt(int64(i+1)))
		if err != nil {
			return "", err
		}
		j := int(jBig.Int64())
		buf[i], buf[j] = buf[j], buf[i]
	}
	return string(buf), nil
}
