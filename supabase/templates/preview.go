package main

import (
	"embed"
	"errors"
	"fmt"
	"html/template"
	"net/url"
	"os"
	"strconv"
)

//go:embed magic-link.html confirmation.html
var codeTemplates embed.FS

func previewTemplate(origin, kind, existing string) (string, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Opaque != "" ||
		(u.EscapedPath() != "" && u.EscapedPath() != "/") || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("use the HTTPS preview origin without a path, credentials, query, or fragment")
	}
	if kind != "magic-link" && kind != "confirmation" {
		return "", errors.New("choose magic-link or confirmation")
	}
	if existing == "" {
		return "", errors.New("copy the current Supabase template body first")
	}
	codeBody, err := codeTemplates.ReadFile(kind + ".html")
	if err != nil {
		return "", err
	}
	callback := "https://" + u.Host + "/auth/callback"
	body := "{{if eq .RedirectTo " + strconv.Quote(callback) + "}}" + string(codeBody) + "{{else}}" + existing + "{{end}}"
	if _, err := template.New(kind).Parse(body); err != nil {
		return "", fmt.Errorf("the combined template could not be parsed: %w", err)
	}
	return body, nil
}

func prepare(args []string) error {
	if len(args) != 4 {
		return errors.New("usage: go run supabase/templates/preview.go <preview-origin> <magic-link|confirmation> <current-body.html> <new-body.html>")
	}
	existing, err := os.ReadFile(args[2])
	if err != nil {
		return err
	}
	body, err := previewTemplate(args[0], args[1], string(existing))
	if err != nil {
		return err
	}
	output, err := os.OpenFile(args[3], os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, writeErr := output.WriteString(body)
	return errors.Join(writeErr, output.Close())
}

func main() {
	if err := prepare(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
