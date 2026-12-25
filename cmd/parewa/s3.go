package main

// The three S3 calls Parewa Mail needs (put, list, get), signed with AWS Signature v4.

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// idleConn fails a connection that stops moving, without limiting how long a
// large upload may take.
type idleConn struct {
	net.Conn
	limit time.Duration
}

func (c idleConn) Read(p []byte) (int, error) {
	if err := c.SetDeadline(time.Now().Add(c.limit)); err != nil {
		return 0, err
	}
	return c.Conn.Read(p)
}

func (c idleConn) Write(p []byte) (int, error) {
	if err := c.SetDeadline(time.Now().Add(c.limit)); err != nil {
		return 0, err
	}
	return c.Conn.Write(p)
}

var s3Client = &http.Client{
	Transport: &http.Transport{
		Proxy:              http.ProxyFromEnvironment,
		DisableCompression: true,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			conn, err := (&net.Dialer{Timeout: 120 * time.Second}).DialContext(ctx, network, address)
			if err != nil {
				return nil, err
			}
			return idleConn{conn, 120 * time.Second}, nil
		},
	},
	// A redirected request would carry a signature for another address.
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

var s3Now = time.Now // replaced in tests

// Bucket is one S3 bucket and a credential for it.
type Bucket struct {
	endpoint, region, bucket, accessKey, secretKey string
}

func s3Quote(text string, keep string) string {
	var out strings.Builder
	for _, b := range []byte(text) {
		if 'a' <= b && b <= 'z' || 'A' <= b && b <= 'Z' || '0' <= b && b <= '9' ||
			strings.IndexByte("-_.~"+keep, b) >= 0 {
			out.WriteByte(b)
		} else {
			fmt.Fprintf(&out, "%%%02X", b)
		}
	}
	return out.String()
}

func hmacSHA256(key []byte, text string) []byte {
	h := hmac.New(sha256.New, key)
	h.Write([]byte(text))
	return h.Sum(nil)
}

func hexSHA256(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

type pair struct{ key, value string }

func (b *Bucket) request(method, key string, query []pair, body []byte) ([]byte, error) {
	what := method + " " + or(key, b.bucket)
	path := "/" + b.bucket
	if key != "" {
		path += "/" + s3Quote(key, "/")
	}
	slices.SortFunc(query, func(a, b pair) int { return strings.Compare(a.key+"\x00"+a.value, b.key+"\x00"+b.value) })
	var parts []string
	for _, p := range query {
		parts = append(parts, s3Quote(p.key, "")+"="+s3Quote(p.value, ""))
	}
	queryString := strings.Join(parts, "&")
	endpoint, err := url.Parse(b.endpoint)
	if err != nil {
		return nil, failf("%s: %v", what, err)
	}
	now := s3Now().UTC().Format("20060102T150405Z")
	headers := map[string]string{"host": endpoint.Host, "x-amz-content-sha256": hexSHA256(body), "x-amz-date": now}
	if method == "PUT" { // some servers decode form data, so say what this is
		headers["content-type"] = "application/octet-stream"
	}
	var names []string
	for name := range headers {
		names = append(names, name)
	}
	slices.Sort(names)
	var canonicalHeaders strings.Builder
	for _, name := range names {
		canonicalHeaders.WriteString(name + ":" + headers[name] + "\n")
	}
	signed := strings.Join(names, ";")
	canonical := strings.Join([]string{method, path, queryString, canonicalHeaders.String(), signed,
		headers["x-amz-content-sha256"]}, "\n")
	scope := now[:8] + "/" + b.region + "/s3/aws4_request"
	toSign := strings.Join([]string{"AWS4-HMAC-SHA256", now, scope, hexSHA256([]byte(canonical))}, "\n")
	signing := []byte("AWS4" + b.secretKey)
	for _, part := range strings.Split(scope, "/") {
		signing = hmacSHA256(signing, part)
	}

	target := b.endpoint + path
	if queryString != "" {
		target += "?" + queryString
	}
	var reader io.Reader
	if method == "PUT" {
		reader = bytes.NewReader(body)
	}
	request, err := http.NewRequest(method, target, reader)
	if err != nil {
		return nil, failf("%s: %v", what, err)
	}
	for name, value := range headers {
		if name != "host" {
			request.Header.Set(name, value)
		}
	}
	request.Header.Set("Authorization", fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		b.accessKey, scope, signed, hex.EncodeToString(hmacSHA256(signing, toSign))))
	response, err := s3Client.Do(request)
	if err != nil {
		return nil, failf("%s: %v", what, err)
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if response.StatusCode < 200 || response.StatusCode > 299 {
		text := []rune(strings.ToValidUTF8(string(data), string(utf8.RuneError)))
		return nil, failf("%s: HTTP %d %s", what, response.StatusCode, string(text[:min(len(text), 300)]))
	}
	if err != nil {
		return nil, failf("%s: %v", what, err)
	}
	return data, nil
}

func (b *Bucket) put(key string, body []byte) error {
	_, err := b.request("PUT", key, nil, body)
	return err
}

func (b *Bucket) get(key string) ([]byte, error) { return b.request("GET", key, nil, nil) }

func (b *Bucket) list(prefix string) ([]string, error) {
	var keys []string
	token := ""
	for {
		query := []pair{{"list-type", "2"}, {"prefix", prefix}}
		if token != "" {
			query = append(query, pair{"continuation-token", token})
		}
		data, err := b.request("GET", "", query, nil)
		if err != nil {
			return nil, err
		}
		var page struct {
			Contents []struct {
				Key string
			}
			NextContinuationToken string
		}
		if err := xml.Unmarshal(data, &page); err != nil {
			return nil, failf("GET %s: unreadable listing: %v", b.bucket, err)
		}
		for _, item := range page.Contents {
			keys = append(keys, item.Key)
		}
		if token = page.NextContinuationToken; token == "" {
			return keys, nil
		}
	}
}
