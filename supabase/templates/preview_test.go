package main

import (
	"bytes"
	"html/template"
	"strings"
	"testing"
)

func TestPreviewCodeAndUnchangedFallback(t *testing.T) {
	const origin = "https://preview.example.test"
	const existing = "<h2>Existing email</h2>\r\n<p><a href=\"{{ .ConfirmationURL }}\">Continue</a></p>\r\n"
	const link = "https://auth.example.test/verify?token=fixture&type=email"
	const token = "012345"
	for _, kind := range []string{"magic-link", "confirmation"} {
		t.Run(kind, func(t *testing.T) {
			body, err := previewTemplate(origin+"/", kind, existing)
			if err != nil {
				t.Fatal(err)
			}
			combined := template.Must(template.New(kind).Parse(body))
			original := template.Must(template.New(kind).Parse(existing))
			for _, redirect := range []string{origin + "/auth/callback", "https://use-penpal.vercel.app/auth/callback",
				origin + ".other.test/auth/callback", origin + "/auth/callback?extra=1", origin + "/another-path", ""} {
				data := map[string]string{"RedirectTo": redirect, "Token": token, "ConfirmationURL": link}
				var actual, fallback bytes.Buffer
				if err := combined.Execute(&actual, data); err != nil {
					t.Fatal(err)
				}
				if redirect == origin+"/auth/callback" {
					if !strings.Contains(actual.String(), ">"+token+"<") || strings.Contains(actual.String(), "href=") {
						t.Fatal("expected a six-digit code with its leading zero and no links")
					}
					continue
				}
				if err := original.Execute(&fallback, data); err != nil {
					t.Fatal(err)
				}
				if !bytes.Equal(actual.Bytes(), fallback.Bytes()) {
					t.Errorf("existing rendered body changed for %q", redirect)
				}
			}
		})
	}
}
