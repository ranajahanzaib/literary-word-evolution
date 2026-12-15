package main

import (
	"bytes"
	"compress/gzip"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func remainingTestMux(t *testing.T) *http.ServeMux {
	t.Helper()
	app := testApp(t)
	books := []SourceBook{
		{ID: "1", Title: "First", Year: 1450, Tokens: 100, SourceURL: "https://example.org/1",
			Authors: []BibliographicAuthor{{ID: "a", Name: "Author A", Role: "author"}}},
		{ID: "2", Title: "Second", Year: 1550, Tokens: 200, SourceURL: "https://example.org/2",
			Authors: []BibliographicAuthor{{ID: "b", Name: "=Author B", Role: "author"}, {ID: "e", Name: "Editor", Role: "editor"}}},
	}
	corpus := Corpus{
		Dataset: Dataset{Name: "Fixture", Profile: "starter", Source: "https://example.org", DatasetFingerprint: "fixture",
			BibliographicMetadataSHA: "catalog", FrequencyPeriodWidthYears: 100, Books: books},
		Periods: []Period{{Period: "1400s", Tokens: 100, Books: 1}, {Period: "1500s", Tokens: 200, Books: 1}},
		Analyses: map[string]RawAnalysis{
			"love":   {Counts: map[string]Counts{"1400s": {Count: 2, BooksContaining: 1}, "1500s": {Count: 3, BooksContaining: 1}}},
			"nature": {Counts: map[string]Counts{"1400s": {Count: 1, BooksContaining: 1}}},
		},
		DocumentCounts: map[string][]int{"love": {2, 3}, "nature": {1, 0}},
	}
	write := func(path string, value any) {
		t.Helper()
		content, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, content, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(app.dataDir, "processed", "starter.json"), corpus)
	index := ConcordanceIndex{SchemaVersion: 1, DatasetFingerprint: "fixture",
		Passages: []Passage{
			{BookID: "1", Title: "First", Year: 1450, Text: "Love is here.", OriginalStartByte: 0, OriginalEndByte: 13},
			{BookID: "2", Title: "Second", Year: 1550, Text: "Love returns.", OriginalStartByte: 5, OriginalEndByte: 18},
		}, Tokens: map[string][]int{"love": {0, 1}}}
	dir := filepath.Join(app.dataDir, "indexes")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	var compressed bytes.Buffer
	zip := gzip.NewWriter(&compressed)
	if err := json.NewEncoder(zip).Encode(index); err != nil {
		t.Fatal(err)
	}
	if err := zip.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "concordance.json.gz"), compressed.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	registerRemainingRoutes(mux, app)
	return mux
}

func TestRemainingEndpoints(t *testing.T) {
	mux := remainingTestMux(t)
	for _, test := range []struct {
		path     string
		status   int
		contains []string
	}{
		{"/api/v1/health", 200, []string{`"status":"ok"`}},
		{"/api/v1/words/love/contexts?period=1500s&limit=1", 200, []string{`"source_url":"https://example.org/2"`, `"book_id":"2"`}},
		{"/api/v1/words/love/contexts?context=1", 400, []string{"context"}},
		{"/api/v1/words/love/contexts?period=bad", 400, []string{"period"}},
		{"/api/v1/words/love/authors?period=1500s", 200, []string{`"id":"b"`, `"count":3`, `"eligible_tokens":200`}},
		{"/api/v1/words/love/authors?limit=1&offset=1", 200, []string{`"id":"a"`, `"has_more":false`}},
		{"/api/v1/words/love/authors?limit=101", 400, []string{"limit"}},
		{"/api/v1/words/missing/authors", 404, []string{"no indexed occurrence"}},
	} {
		t.Run(test.path, func(t *testing.T) {
			response := httptest.NewRecorder()
			mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, test.path, nil))
			if response.Code != test.status {
				t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
			}
			for _, text := range test.contains {
				if !strings.Contains(response.Body.String(), text) {
					t.Errorf("missing %q in %s", text, response.Body.String())
				}
			}
		})
	}
}

func TestExportsMatchSelectedDataAndProvenance(t *testing.T) {
	mux := remainingTestMux(t)
	for _, input := range []string{
		`{"kind":"frequency","format":"json","word":"love","period":"1500s"}`,
		`{"kind":"contexts","format":"json","word":"love","period":"1500s","limit":1}`,
		`{"kind":"authors","format":"json","word":"love","period":"1500s"}`,
		`{"kind":"comparison","format":"json","words":["love","nature"],"period":"1500s"}`,
	} {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/v1/exports", strings.NewReader(input)))
		if response.Code != 200 {
			t.Fatalf("%s: status=%d body=%s", input, response.Code, response.Body.String())
		}
		var body struct {
			Configuration exportRequest `json:"configuration"`
			Provenance    struct {
				Dataset map[string]any `json:"dataset"`
			} `json:"provenance"`
			Data map[string]any `json:"data"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Provenance.Dataset["dataset_fingerprint"] != "fixture" || body.Configuration.Period != "1500s" {
			t.Fatalf("missing provenance or filter: %s", response.Body.String())
		}
		switch body.Configuration.Kind {
		case "frequency":
			if rows := body.Data["frequency"].([]any); len(rows) != 1 || rows[0].(map[string]any)["count"] != float64(3) {
				t.Fatal(body.Data)
			}
		case "contexts":
			if rows := body.Data["results"].([]any); len(rows) != 1 || rows[0].(map[string]any)["source_url"] != "https://example.org/2" {
				t.Fatal(body.Data)
			}
		case "authors":
			if rows := body.Data["authors"].([]any); len(rows) != 1 || rows[0].(map[string]any)["id"] != "b" {
				t.Fatal(body.Data)
			}
		case "comparison":
			if rows := body.Data["series"].([]any); len(rows) != 2 || len(rows[0].(map[string]any)["frequency"].([]any)) != 1 {
				t.Fatal(body.Data)
			}
		}
	}
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/v1/exports", strings.NewReader(`{"kind":"authors","format":"csv","word":"love"}`)))
	if response.Code != 200 || !strings.HasPrefix(response.Header().Get("Content-Type"), "text/csv") ||
		!strings.Contains(response.Header().Get("Content-Disposition"), "authors.csv") {
		t.Fatalf("status=%d headers=%v body=%s", response.Code, response.Header(), response.Body.String())
	}
	rows, err := csv.NewReader(bytes.NewReader(response.Body.Bytes())).ReadAll()
	if err != nil || len(rows) != 4 || rows[1][0] != "provenance" || rows[2][0] != "data" || !strings.Contains(response.Body.String(), "'=Author B") {
		t.Fatalf("invalid CSV: %v %v", rows, err)
	}
}

func TestExportsRejectInvalidRequests(t *testing.T) {
	mux := remainingTestMux(t)
	for _, input := range []string{
		`{}`, `{"kind":"frequency","format":"xml","word":"love"}`,
		`{"kind":"frequency","format":"json","word":"love","limit":1}`,
		`{"kind":"contexts","format":"json","word":"love","context":1}`,
		`{"kind":"authors","format":"json","word":"love","period":"bad"}`,
		`{"kind":"comparison","format":"json","words":["love","love"]}`,
		`{"kind":"frequency","format":"json","word":"love","extra":1}`,
		`{"kind":"frequency","format":"json","word":"love"} {}`,
	} {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/v1/exports", strings.NewReader(input)))
		if response.Code != 400 {
			t.Errorf("%s: status=%d body=%s", input, response.Code, response.Body.String())
		}
	}
	response := httptest.NewRecorder()
	oversized := "{\"kind\":\"frequency\",\"format\":\"json\",\"word\":\"" + strings.Repeat("x", 5000) + "\"}"
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/v1/exports", strings.NewReader(oversized)))
	if response.Code != 413 {
		t.Fatalf("oversized status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestCSVExportsIncludeSelectedRows(t *testing.T) {
	mux := remainingTestMux(t)
	for _, test := range []struct {
		input  string
		column string
	}{
		{`{"kind":"frequency","format":"csv","word":"love","period":"1500s"}`, "per_million"},
		{`{"kind":"contexts","format":"csv","word":"love","period":"1500s"}`, "source_url"},
		{`{"kind":"comparison","format":"csv","words":["love","nature"],"period":"1500s"}`, "per_million"},
	} {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/v1/exports", strings.NewReader(test.input)))
		rows, err := csv.NewReader(bytes.NewReader(response.Body.Bytes())).ReadAll()
		if response.Code != 200 || err != nil || len(rows) < 3 || !strings.Contains(strings.Join(rows[0], ","), test.column) {
			t.Errorf("%s: status=%d rows=%v error=%v", test.input, response.Code, rows, err)
		}
	}
}
