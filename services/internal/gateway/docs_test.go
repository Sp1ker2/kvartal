package gateway

import (
	"encoding/json"
	"os"
	"regexp"
	"strings"
	"testing"
)

// Documentation that lies is worse than none: every address open to the outside is described, and nothing else is.
func TestEveryAddressIsDescribed(t *testing.T) {
	served := map[string]bool{}
	for _, file := range []string{"gateway.go", "control.go"} {
		code, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range regexp.MustCompile(`"([A-Z]+ /api/[^"]*)"`).FindAllStringSubmatch(string(code), -1) {
			served[m[1]] = true
		}
	}
	b, err := os.ReadFile("../../../web/public/docs/openapi.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Paths map[string]map[string]any
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	for path, all := range doc.Paths {
		for verb := range all {
			name := strings.ToUpper(verb) + " " + path
			if !served[name] {
				t.Errorf("%s is described but not served", name)
			}
			delete(served, name)
		}
	}
	for name := range served {
		t.Errorf("%s is served but not described", name)
	}
}
