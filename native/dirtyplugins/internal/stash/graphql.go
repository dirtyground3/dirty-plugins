package stash

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

var ErrUnreachable = errors.New("Could not reach Stash")

// Call sends one GraphQL request to the Stash that started this process.
func (c *Connection) Call(ctx context.Context, timeout time.Duration, query string, variables map[string]any, target any) error {
	body, err := json.Marshal(map[string]any{"query": query, "variables": variables})
	if err != nil {
		return err
	}
	req, err := c.Request(http.MethodPost, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := Client(timeout).Do(req.WithContext(ctx))
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return ErrUnreachable
	}
	defer resp.Body.Close()
	c.Renew(resp)
	var result struct {
		Errors []struct{ Message string }
		Data   json.RawMessage
	}
	if resp.StatusCode != http.StatusOK || Decode(json.NewDecoder(io.LimitReader(resp.Body, 256<<20)), &result) != nil {
		return fmt.Errorf("Stash answered with HTTP %d", resp.StatusCode)
	}
	if len(result.Errors) > 0 {
		messages := make([]string, len(result.Errors))
		for i, e := range result.Errors {
			messages[i] = e.Message
		}
		return errors.New(strings.Join(messages, "; "))
	}
	return json.Unmarshal(result.Data, target)
}

// Decode reads one JSON value and refuses anything after it.
func Decode(decoder *json.Decoder, target any) error {
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return errors.New("unexpected data after the JSON value")
	}
	return nil
}
