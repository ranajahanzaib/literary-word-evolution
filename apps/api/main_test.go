package main

import (
	"compress/gzip"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFullConcordanceServesChecksumVerifiedSQLiteResults(t *testing.T) {
	app := testApp(t)
	text := "The king spoke of the rose and the rose returned."
	source := filepath.Join(app.dataDir, "raw", "pg19", "train", "1.txt")
	if err := os.MkdirAll(filepath.Dir(source), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(source, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256([]byte(text))
	checksum := hex.EncodeToString(digest[:])
	indexDir := filepath.Join(app.dataDir, "indexes", "full-concordance", "full-corpus-test")
	if err := os.MkdirAll(indexDir, 0o755); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(indexDir, "concordance.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL)`,
		`CREATE TABLE books(book_id TEXT PRIMARY KEY,title TEXT,year INTEGER,period TEXT,split TEXT,source_url TEXT,source_sha256 TEXT,passage_count INTEGER)`,
		`CREATE TABLE passages(passage_pk INTEGER PRIMARY KEY,passage_id TEXT,book_id TEXT,title TEXT,year INTEGER,period TEXT,split TEXT,source_url TEXT,text TEXT,original_start_byte INTEGER,original_end_byte INTEGER)`,
		`CREATE TABLE postings(token TEXT,passage_pk INTEGER,positions_json TEXT,PRIMARY KEY(token,passage_pk))`,
	} {
		if _, err := db.Exec(statement); err != nil {
			db.Close()
			t.Fatalf("%s: %v", statement, err)
		}
	}
	if _, err := db.Exec(`INSERT INTO metadata VALUES('fingerprint','fixture-fingerprint'),('schema_version','1')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO books VALUES(?,?,?,?,?,?,?,?)`, "1", "Fixture Book", 1450, "1400s", "train", "https://example.org/1", checksum, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO passages VALUES(?,?,?,?,?,?,?,?,?,?,?)`, 1, "pg19:1:0:sent-0", "1", "Fixture Book", 1450, "1400s", "train", "https://example.org/1", text, 0, len(text)); err != nil {
		t.Fatal(err)
	}
	seenTokens := make(map[string]bool)
	for _, token := range sentenceTokens(text) {
		if seenTokens[token] {
			continue
		}
		seenTokens[token] = true
		if _, err := db.Exec(`INSERT INTO postings VALUES(?,1,'[]')`, token); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	manifest := `{"schema_version":1,"profile":"full-corpus","complete":true,"dataset_fingerprint":"fixture-fingerprint","metadata_sha256":"fixture-metadata","generated_at":"2026-12-02T00:00:00Z","summary":{"eligible_book_count":1},"periods":[{"period":"1400s","books":1}],"database":{"path":"concordance.sqlite"}}`
	if err := os.WriteFile(filepath.Join(indexDir, "manifest.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	app.concordance(response, httptest.NewRequest("GET", "/api/v1/concordance?q=rose&profile=full-corpus", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var body struct {
		Results []Passage `json:"results"`
		Dataset struct {
			Profile string `json:"profile"`
		} `json:"dataset"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Results) != 1 || body.Results[0].MatchText != "rose" || body.Results[0].OriginalStartByte != strings.Index(text, "rose") || body.Dataset.Profile != "full-corpus" {
		t.Fatalf("unexpected full result: %+v", body)
	}
}

func testApp(t *testing.T) *App {
	t.Helper()
	root := t.TempDir()
	processed := filepath.Join(root, "processed")
	if err := os.MkdirAll(processed, 0o755); err != nil {
		t.Fatal(err)
	}
	fixture := `{"dataset":{"name":"synthetic-test-fixture","profile":"test","source":"local fixture","books":[]},"periods":[{"period":"1400s","tokens":1000,"books":1},{"period":"1500s","tokens":2000,"books":2}],"analyses":{"love":{"counts":{"1400s":{"count":2,"books_containing":1}},"passages":[]},"love story":{"counts":{"1400s":{"count":1,"books_containing":1}},"passages":[]},"nature":{"counts":{},"passages":[]}}}`
	if err := os.WriteFile(filepath.Join(processed, "starter.json"), []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	return &App{dataDir: root}
}

func semanticTestApp(t *testing.T) *App {
	t.Helper()
	app := testApp(t)
	corpus := `{"dataset":{"name":"PG-19","profile":"test","dataset_fingerprint":"semantic-test-fingerprint","books":[]},"periods":[{"period":"1400s","tokens":1000,"books":1},{"period":"1500s","tokens":2000,"books":2}],"analyses":{}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "starter.json"), []byte(corpus), 0o644); err != nil {
		t.Fatal(err)
	}
	modelDir := filepath.Join(app.dataDir, "models", "pg19-starter")
	if err := os.MkdirAll(modelDir, 0o755); err != nil {
		t.Fatal(err)
	}
	training := `{"dataset_fingerprint":"semantic-test-fingerprint","numerical_backend_check":{"negative_one_dot_product":"passed"}}`
	if err := os.WriteFile(filepath.Join(modelDir, "training-manifest.json"), []byte(training), 0o644); err != nil {
		t.Fatal(err)
	}
	semantic := `{"dataset_fingerprint":"semantic-test-fingerprint","model":"word2vec-skipgram","reference_period":"1500s","generated_at":"2026-12-01T00:00:00Z","words":{"bloom":{"frequency":[{"period":"1400s","count":2,"books_containing":1,"books_in_sample":1,"tokens":1000,"per_million":2000}],"neighborhoods":[{"period":"1400s","neighbors":[{"word":"flower","cosine_similarity":0.75,"count":10,"position":{"x":0.2,"y":0.3}},{"word":"spring","cosine_similarity":0.7,"count":8,"position":{"x":0.4,"y":0.5}}],"trajectory":{"x":0.2,"y":0.3}},{"period":"1500s","neighbors":[{"word":"blossom","cosine_similarity":0.8,"count":12,"position":{"x":0.6,"y":0.7}}],"trajectory":{"x":0.6,"y":0.7}}],"drift":[{"from":"1400s","to":"1500s","cosine_displacement":0.25,"neighbor_turnover":0.5,"shared_neighbors":1}],"inference_status":"insufficient historical evidence for an inferential semantic-change claim","target_excluded_anchor_rmse_mean":0.15,"frequency_matched_controls":{"status":"complete","matched_words":["plant"]}}}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "semantic-atlas.json"), []byte(semantic), 0o644); err != nil {
		t.Fatal(err)
	}
	seed := `{"dataset_fingerprint":"semantic-test-fingerprint","model":"word2vec-skipgram","generated_at":"2026-12-01T00:02:00Z","interpretation":"Seed sensitivity fixture.","words":{"bloom":{"transitions":[{"from":"1400s","to":"1500s","cosine_displacement":{"mean":0.2,"sample_sd":0.03}}]}}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "semantic-seed-stability.json"), []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}
	return app
}

func TestAnalysisSentenceSpansPreserveOriginalUTF8ByteOffsets(t *testing.T) {
	source := "İ header\r\n*** START OF TEST EBOOK ***\r\nÉté was remembered as a beautiful season in this old historical account.\r\nA <offensive_placeholder> phrase stays excluded while the remainder of this historical sentence is retained.\r\n*** END OF TEST EBOOK ***\r\nfooter"
	spans := analysisSentenceSpans(source)
	if len(spans) < 2 {
		t.Fatalf("expected two source sentence spans, got %+v", spans)
	}
	first := spans[0]
	if got := source[first.OriginalStartByte:first.OriginalEndByte]; got != first.Text {
		t.Fatalf("byte span = %q, sentence = %q", got, first.Text)
	}
	if first.OriginalStartByte != strings.Index(source, "Été") {
		t.Fatalf("UTF-8 byte start = %d, want %d", first.OriginalStartByte, strings.Index(source, "Été"))
	}
	second := spans[1]
	if second.OriginalStartByte != strings.Index(source, "A <offensive_placeholder>") {
		t.Fatalf("placeholder altered following source offset: got %d", second.OriginalStartByte)
	}
}

func TestCorpusCoverageReportsSampleYearsAndFingerprintMatchedInventory(t *testing.T) {
	app := testApp(t)
	fixture := `{"dataset":{"name":"PG-19","profile":"test","metadata_sha256":"fixture-metadata","dataset_fingerprint":"fixture-fingerprint","token_count":30,"books":[{"id":"1","title":"A","year":1702,"tokens":10},{"id":"2","title":"B","year":1702,"tokens":20},{"id":"3","title":"C","year":0,"tokens":5}]},"periods":[{"period":"1700s","tokens":30,"books":2}],"analyses":{}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "starter.json"), []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(app.dataDir, "manifests"), 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `{"metadata":{"sha256":"fixture-metadata"},"summary":{"metadata_book_count":28752,"file_count":27,"valid_file_count":26,"metadata_ids_without_local_text_count":28725}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "manifests", "pg19-ingestion.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	app.corpusCoverage(response, httptest.NewRequest("GET", "/api/v1/corpus/coverage", nil))
	if response.Code != 200 {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Sample struct {
			SelectedBooks int `json:"selected_books"`
			EligibleBooks int `json:"eligible_books"`
			Years         []struct {
				Year   int `json:"year"`
				Books  int `json:"books"`
				Tokens int `json:"tokens"`
			} `json:"year_distribution"`
		} `json:"sample"`
		Inventory  map[string]any `json:"source_inventory"`
		Exclusions string         `json:"full_corpus_exclusions"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Sample.SelectedBooks != 3 || body.Sample.EligibleBooks != 2 || len(body.Sample.Years) != 1 || body.Sample.Years[0].Year != 1702 || body.Sample.Years[0].Tokens != 30 {
		t.Fatalf("unexpected sample coverage: %+v", body.Sample)
	}
	if body.Inventory["status"] != "current" || body.Inventory["metadata_record_count"] != float64(28752) {
		t.Fatalf("matching inventory was not reported: %+v", body.Inventory)
	}
	if !strings.Contains(body.Exclusions, "not-computed") {
		t.Fatalf("full-corpus exclusion status is unclear: %q", body.Exclusions)
	}
}

func TestAPIMiddlewareEnforcesCORSAllowlistAndPreflight(t *testing.T) {
	policy := corsPolicy{origins: []string{"https://atlas.example"}}
	handler := apiMiddleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}), policy, newAPIRateLimiter(0))
	allowed := httptest.NewRequest(http.MethodGet, "/api/v1/corpus", nil)
	allowed.Header.Set("Origin", "https://atlas.example")
	allowedResponse := httptest.NewRecorder()
	handler.ServeHTTP(allowedResponse, allowed)
	if allowedResponse.Code != http.StatusOK || allowedResponse.Header().Get("Access-Control-Allow-Origin") != "https://atlas.example" {
		t.Fatalf("allowed CORS request failed: status=%d headers=%v", allowedResponse.Code, allowedResponse.Header())
	}
	preflight := httptest.NewRequest(http.MethodOptions, "/api/v1/corpus", nil)
	preflight.Header.Set("Origin", "https://atlas.example")
	preflight.Header.Set("Access-Control-Request-Method", "GET")
	preflightResponse := httptest.NewRecorder()
	handler.ServeHTTP(preflightResponse, preflight)
	if preflightResponse.Code != http.StatusNoContent || preflightResponse.Header().Get("Access-Control-Allow-Methods") != "GET, POST, OPTIONS" {
		t.Fatalf("CORS preflight failed: status=%d headers=%v", preflightResponse.Code, preflightResponse.Header())
	}
	disallowed := httptest.NewRequest(http.MethodGet, "/api/v1/corpus", nil)
	disallowed.Header.Set("Origin", "https://other.example")
	disallowedResponse := httptest.NewRecorder()
	handler.ServeHTTP(disallowedResponse, disallowed)
	if disallowedResponse.Code != http.StatusForbidden {
		t.Fatalf("unlisted origin status=%d, want %d", disallowedResponse.Code, http.StatusForbidden)
	}
}

func TestAPIMiddlewareRateLimitsByRemoteClient(t *testing.T) {
	handler := apiMiddleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}), corsPolicy{}, newAPIRateLimiter(1))
	first := httptest.NewRequest(http.MethodGet, "/api/v1/corpus", nil)
	first.RemoteAddr = "192.0.2.10:1000"
	firstResponse := httptest.NewRecorder()
	handler.ServeHTTP(firstResponse, first)
	if firstResponse.Code != http.StatusOK || firstResponse.Header().Get("RateLimit-Remaining") != "0" {
		t.Fatalf("first request was not admitted: status=%d headers=%v", firstResponse.Code, firstResponse.Header())
	}
	second := httptest.NewRequest(http.MethodGet, "/api/v1/corpus", nil)
	second.RemoteAddr = "192.0.2.10:2000"
	secondResponse := httptest.NewRecorder()
	handler.ServeHTTP(secondResponse, second)
	if secondResponse.Code != http.StatusTooManyRequests || secondResponse.Header().Get("Retry-After") == "" {
		t.Fatalf("over-limit request was not rejected with retry guidance: status=%d headers=%v", secondResponse.Code, secondResponse.Header())
	}
}

func TestRateLimitConfigurationSupportsDefaultsAndExplicitDisable(t *testing.T) {
	t.Setenv("ATLAS_API_RATE_LIMIT_PER_MINUTE", "")
	limit, err := configuredRateLimit()
	if err != nil || limit != 120 {
		t.Fatalf("default rate limit = %d, err=%v", limit, err)
	}
	t.Setenv("ATLAS_API_RATE_LIMIT_PER_MINUTE", "0")
	limit, err = configuredRateLimit()
	if err != nil || limit != 0 {
		t.Fatalf("disabled rate limit = %d, err=%v", limit, err)
	}
	t.Setenv("ATLAS_API_RATE_LIMIT_PER_MINUTE", "many")
	if _, err := configuredRateLimit(); err == nil {
		t.Fatal("invalid rate-limit configuration was accepted")
	}
}

func TestCORSConfigurationParsesExactOriginsAndRejectsPaths(t *testing.T) {
	t.Setenv("ATLAS_API_CORS_ORIGINS", " https://atlas.example,https://research.example ")
	policy, err := configuredCORS()
	if err != nil {
		t.Fatal(err)
	}
	if allowed, wildcard := policy.allows("https://atlas.example"); !allowed || wildcard {
		t.Fatalf("exact origin policy = allowed:%t wildcard:%t", allowed, wildcard)
	}
	if allowed, _ := policy.allows("https://atlas.example.evil.test"); allowed {
		t.Fatal("origin suffix unexpectedly matched the allowlist")
	}
	t.Setenv("ATLAS_API_CORS_ORIGINS", "https://atlas.example/path")
	if _, err := configuredCORS(); err == nil {
		t.Fatal("CORS origin with a path was accepted")
	}
}

func TestConditionalCachingUsesDatasetVersionAndResponseBody(t *testing.T) {
	app := testApp(t)
	path := filepath.Join(app.dataDir, "processed", "starter.json")
	fixture := `{"dataset":{"name":"PG-19","profile":"test","metadata_sha256":"metadata","dataset_fingerprint":"fingerprint-one","token_count":1,"books":[]},"periods":[],"analyses":{}}`
	if err := os.WriteFile(path, []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	handler := cacheResponses(app, http.HandlerFunc(app.corpusSummary))
	request := httptest.NewRequest(http.MethodGet, "/api/v1/corpus", nil)
	first := httptest.NewRecorder()
	handler.ServeHTTP(first, request)
	firstTag := first.Header().Get("ETag")
	if first.Code != http.StatusOK || !strings.Contains(firstTag, "fingerprint-one") || first.Header().Get("Cache-Control") != "public, max-age=60, stale-while-revalidate=300" {
		t.Fatalf("first cacheable response missing versioned validator: status=%d headers=%v", first.Code, first.Header())
	}
	conditional := httptest.NewRequest(http.MethodGet, "/api/v1/corpus", nil)
	conditional.Header.Set("If-None-Match", firstTag)
	notModified := httptest.NewRecorder()
	handler.ServeHTTP(notModified, conditional)
	if notModified.Code != http.StatusNotModified || notModified.Body.Len() != 0 {
		t.Fatalf("matching ETag did not produce an empty 304: status=%d body=%q", notModified.Code, notModified.Body.String())
	}
	app.corpus.Dataset.DatasetFingerprint = "fingerprint-two"
	changed := httptest.NewRecorder()
	handler.ServeHTTP(changed, httptest.NewRequest(http.MethodGet, "/api/v1/corpus", nil))
	if changed.Code != http.StatusOK || changed.Header().Get("ETag") == firstTag || !strings.Contains(changed.Header().Get("ETag"), "fingerprint-two") {
		t.Fatalf("changed dataset version retained old validator: status=%d headers=%v", changed.Code, changed.Header())
	}
}

func TestRequestTimeoutReturnsStructuredServiceUnavailable(t *testing.T) {
	handler := requestTimeout(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
		time.Sleep(20 * time.Millisecond)
	}), time.Millisecond)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/search?q=love", nil))
	if response.Code != http.StatusServiceUnavailable || response.Header().Get("Content-Type") != "application/json; charset=utf-8" || !strings.Contains(response.Body.String(), `"request timed out"`) {
		t.Fatalf("timeout response was not structured: status=%d headers=%v body=%s", response.Code, response.Header(), response.Body.String())
	}
}

func TestRequestTargetAndSearchQueryHaveComplexityBounds(t *testing.T) {
	app := testApp(t)
	handler := apiMiddleware(http.HandlerFunc(app.search), corsPolicy{}, newAPIRateLimiter(0))
	tooLongSearch := httptest.NewRequest(http.MethodGet, "/api/v1/search?q="+strings.Repeat("a", 101), nil)
	searchResponse := httptest.NewRecorder()
	handler.ServeHTTP(searchResponse, tooLongSearch)
	if searchResponse.Code != http.StatusBadRequest {
		t.Fatalf("search query length status=%d, want 400", searchResponse.Code)
	}
	tooLongTarget := httptest.NewRequest(http.MethodGet, "/api/v1/search?q="+strings.Repeat("a", 2050), nil)
	targetResponse := httptest.NewRecorder()
	handler.ServeHTTP(targetResponse, tooLongTarget)
	if targetResponse.Code != http.StatusRequestURITooLong {
		t.Fatalf("request target status=%d, want 414", targetResponse.Code)
	}
}

func TestCollocationRejectsInvalidPeriodBeforeScanningFiles(t *testing.T) {
	app := testApp(t)
	request := httptest.NewRequest(http.MethodGet, "/api/v1/words/love/collocations?period=not-a-period", nil)
	request.SetPathValue("word", "love")
	response := httptest.NewRecorder()
	app.collocations(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("invalid period status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestRequestTimeoutConfigurationHasBoundedDuration(t *testing.T) {
	t.Setenv("ATLAS_API_REQUEST_TIMEOUT", "")
	timeout, err := configuredRequestTimeout()
	if err != nil || timeout != 30*time.Second {
		t.Fatalf("default request timeout = %s, err=%v", timeout, err)
	}
	t.Setenv("ATLAS_API_REQUEST_TIMEOUT", "250ms")
	timeout, err = configuredRequestTimeout()
	if err != nil || timeout != 250*time.Millisecond {
		t.Fatalf("configured request timeout = %s, err=%v", timeout, err)
	}
	for _, value := range []string{"0s", "10m", "invalid"} {
		t.Setenv("ATLAS_API_REQUEST_TIMEOUT", value)
		if _, err := configuredRequestTimeout(); err == nil {
			t.Errorf("invalid timeout %q was accepted", value)
		}
	}
}

func TestBookCatalogFilteringAndPagination(t *testing.T) {
	app := testApp(t)
	fixture := `{"dataset":{"name":"PG-19","profile":"test","dataset_fingerprint":"fixture","books":[{"id":"10","title":"Zed","year":1800,"split":"train","source_url":"https://example.test/10","sha256":"a","tokens":100},{"id":"2","title":"Alpha","year":1750,"split":"validation","source_url":"https://example.test/2","sha256":"b","tokens":200},{"id":"3","title":"Beta","year":1751,"split":"train","source_url":"https://example.test/3","sha256":"c","tokens":50} ]},"periods":[{"period":"1700s","tokens":250,"books":2},{"period":"1800s","tokens":100,"books":1}],"analyses":{}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "starter.json"), []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/books?period=1700s&limit=1&offset=1", nil)
	response := httptest.NewRecorder()
	app.books(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var body struct {
		Books  []SourceBook `json:"books"`
		Total  int          `json:"total"`
		Limit  int          `json:"limit"`
		Offset int          `json:"offset"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Total != 2 || body.Limit != 1 || body.Offset != 1 || len(body.Books) != 1 || body.Books[0].ID != "3" {
		t.Fatalf("filter and pagination mismatch: %+v", body)
	}
}

func TestAuthorCatalogFilteringAndProfileStatistics(t *testing.T) {
	app := testApp(t)
	authorID := "author-0123456789abcdef"
	fixture := `{"dataset":{"name":"PG-19","profile":"test","dataset_fingerprint":"fixture","bibliographic_metadata_sha256":"catalog-sha","bibliographic_metadata_source":"catalog.csv.gz","frequency_period_width_years":100,"books":[{"id":"1","title":"First","year":1701,"split":"train","source_url":"https://example.test/1","tokens":1000,"mattr_1000":0.5,"authors":[{"id":"author-0123456789abcdef","name":"Doe, Jane","role":"author","catalog_role":"author"}],"languages":["en"]},{"id":"2","title":"Second","year":1710,"split":"train","source_url":"https://example.test/2","tokens":1000,"mattr_1000":0.6,"authors":[{"id":"author-0123456789abcdef","name":"Doe, Jane","role":"author","catalog_role":"author"}],"languages":["en"]},{"id":"3","title":"Other","year":1720,"split":"train","source_url":"https://example.test/3","tokens":1000,"mattr_1000":0.4,"authors":[{"id":"author-fedcba9876543210","name":"Roe, John","role":"author","catalog_role":"author"}],"languages":["fr"]}]},"periods":[{"period":"1700s","tokens":3000,"books":3}],"analyses":{},"document_counts":{"rose":[10,20,0],"lexicon":[12,15,2],"common":[50,50,50]}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "starter.json"), []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	list := httptest.NewRecorder()
	app.authors(list, httptest.NewRequest(http.MethodGet, "/api/v1/authors", nil))
	var listBody struct {
		Authors []AuthorSummary `json:"authors"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &listBody); err != nil {
		t.Fatal(err)
	}
	if list.Code != http.StatusOK || len(listBody.Authors) != 2 || listBody.Authors[0].ID != authorID {
		t.Fatalf("author list mismatch: status=%d body=%s", list.Code, list.Body.String())
	}
	if listBody.Authors[0].BookCount != 2 || listBody.Authors[0].VocabularySize != 3 || listBody.Authors[0].MATTR1000 == nil || *listBody.Authors[0].MATTR1000 != 0.55 {
		t.Fatalf("author summary mismatch: %+v", listBody.Authors[0])
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/authors/"+authorID, nil)
	request.SetPathValue("id", authorID)
	detail := httptest.NewRecorder()
	app.authorByID(detail, request)
	if detail.Code != http.StatusOK || !strings.Contains(detail.Body.String(), `"word":"rose"`) || !strings.Contains(detail.Body.String(), `"shared_vocabulary_size":2`) {
		t.Fatalf("author detail mismatch: status=%d body=%s", detail.Code, detail.Body.String())
	}
	books := httptest.NewRecorder()
	app.books(books, httptest.NewRequest(http.MethodGet, "/api/v1/books?author_id="+authorID+"&language=en", nil))
	if books.Code != http.StatusOK || !strings.Contains(books.Body.String(), `"total":2`) {
		t.Fatalf("author/language book filters mismatch: status=%d body=%s", books.Code, books.Body.String())
	}
}

func TestBookCatalogUsesConfiguredFrequencyPeriodWidth(t *testing.T) {
	app := testApp(t)
	fixture := `{"dataset":{"name":"PG-19","profile":"test","frequency_period_width_years":10,"books":[{"id":"1","title":"Earlier","year":1507,"split":"train","source_url":"https://example.test/1","sha256":"a","tokens":100},{"id":"2","title":"Later","year":1512,"split":"train","source_url":"https://example.test/2","sha256":"b","tokens":200}]},"periods":[{"period":"1500s","tokens":100,"books":1},{"period":"1510s","tokens":200,"books":1}],"analyses":{}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "starter.json"), []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	app.books(response, httptest.NewRequest(http.MethodGet, "/api/v1/books?period=1510s", nil))
	var body struct {
		Books []SourceBook `json:"books"`
		Total int          `json:"total"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusOK || body.Total != 1 || len(body.Books) != 1 || body.Books[0].ID != "2" {
		t.Fatalf("configured decade filter mismatch: status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestBookDetailAndPassageRouteExposeTraceableSourceRanges(t *testing.T) {
	app := testApp(t)
	fixture := `{"dataset":{"name":"PG-19","profile":"test","dataset_fingerprint":"fixture","books":[{"id":"123","title":"The Sample","year":1800,"split":"train","source_url":"https://example.test/123","sha256":"abc","tokens":20}]},"periods":[{"period":"1800s","tokens":20,"books":1}],"analyses":{}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "starter.json"), []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	detail := httptest.NewRequest(http.MethodGet, "/api/v1/books/123", nil)
	detail.SetPathValue("id", "123")
	detailResponse := httptest.NewRecorder()
	app.bookByID(detailResponse, detail)
	if detailResponse.Code != http.StatusOK || !strings.Contains(detailResponse.Body.String(), `"title":"The Sample"`) {
		t.Fatalf("detail route failed: status=%d body=%s", detailResponse.Code, detailResponse.Body.String())
	}
	source := "header\n*** START OF TEST EBOOK ***\nA love story is remembered as an enduring feeling in this old historical account.\n*** END OF TEST EBOOK ***"
	path := filepath.Join(app.dataDir, "raw", "pg19", "train", "123.txt")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(source), 0o644); err != nil {
		t.Fatal(err)
	}
	passageRequest := httptest.NewRequest(http.MethodGet, "/api/v1/books/123/passages?q=love", nil)
	passageRequest.SetPathValue("id", "123")
	passageResponse := httptest.NewRecorder()
	app.bookPassages(passageResponse, passageRequest)
	if passageResponse.Code != http.StatusOK {
		t.Fatalf("passage route failed: status=%d body=%s", passageResponse.Code, passageResponse.Body.String())
	}
	var body struct {
		Passages []Passage `json:"passages"`
	}
	if err := json.Unmarshal(passageResponse.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Passages) != 1 {
		t.Fatalf("expected one matching passage: %+v", body.Passages)
	}
	passage := body.Passages[0]
	if passage.PassageID != fmt.Sprintf("pg19:123:%d-%d", passage.OriginalStartByte, passage.OriginalEndByte) ||
		source[passage.OriginalStartByte:passage.OriginalEndByte] != passage.Text {
		t.Fatalf("passage is not traceable to source bytes: %+v", passage)
	}
}

func TestBookDetailRejectsInvalidAndUnknownIdentifiers(t *testing.T) {
	app := testApp(t)
	for _, testCase := range []struct {
		id     string
		status int
	}{{"../x", http.StatusBadRequest}, {"999", http.StatusNotFound}} {
		request := httptest.NewRequest(http.MethodGet, "/api/v1/books/"+testCase.id, nil)
		request.SetPathValue("id", testCase.id)
		response := httptest.NewRecorder()
		app.bookByID(response, request)
		if response.Code != testCase.status {
			t.Errorf("id %q status=%d, want %d", testCase.id, response.Code, testCase.status)
		}
	}
}

func TestModelsEndpointReportsFingerprintCompatibilityAndAlignment(t *testing.T) {
	app := testApp(t)
	fixture := `{"dataset":{"name":"PG-19","profile":"test","dataset_fingerprint":"current-fingerprint","books":[]},"periods":[{"period":"1400s","tokens":1000,"books":1}],"analyses":{}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "starter.json"), []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	modelRoot := filepath.Join(app.dataDir, "models", "pg19-starter")
	if err := os.MkdirAll(filepath.Join(modelRoot, "word2vec-skipgram"), 0o755); err != nil {
		t.Fatal(err)
	}
	training := `{"dataset_fingerprint":"old-fingerprint","generated_at":"2026-12-01T00:00:00Z","configuration":{"dimensions":100},"runs":[{"model":"word2vec-skipgram","period":"1400s","books":2,"tokens":1200,"vocabulary_size":80,"training_seconds":1.25}]}`
	if err := os.WriteFile(filepath.Join(modelRoot, "training-manifest.json"), []byte(training), 0o644); err != nil {
		t.Fatal(err)
	}
	alignment := `{"model":"word2vec-skipgram","reference_period":"1400s","dataset_fingerprint":"current-fingerprint","generated_at":"2026-12-01T00:01:00Z","anchor_words":["time","world"],"diagnostics":[{"period":"1400s","anchor_count":2,"alignment_rmse":0.25,"aligned_vocabulary_size":80,"reference":true}],"interpretation":"Fit diagnostic only."}`
	if err := os.WriteFile(filepath.Join(modelRoot, "word2vec-skipgram", "alignment-manifest.json"), []byte(alignment), 0o644); err != nil {
		t.Fatal(err)
	}

	response := httptest.NewRecorder()
	app.models(response, httptest.NewRequest(http.MethodGet, "/api/v1/models", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Training struct {
			Status string `json:"status"`
		} `json:"training"`
		Models []struct {
			Model   string `json:"model"`
			Status  string `json:"status"`
			Periods []struct {
				Period string `json:"period"`
				Tokens int64  `json:"tokens"`
			} `json:"periods"`
			Alignment struct {
				Status      string `json:"status"`
				AnchorCount int    `json:"anchor_count"`
			} `json:"alignment"`
		} `json:"models"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Training.Status != "stale" {
		t.Fatalf("training status = %q, want stale", body.Training.Status)
	}
	if len(body.Models) != 3 || body.Models[0].Model != "word2vec-skipgram" || body.Models[0].Status != "stale" || len(body.Models[0].Periods) != 1 || body.Models[0].Periods[0].Tokens != 1200 {
		t.Fatalf("unexpected model records: %+v", body.Models)
	}
	if body.Models[0].Alignment.Status != "complete" || body.Models[0].Alignment.AnchorCount != 2 {
		t.Fatalf("unexpected alignment status: %+v", body.Models[0].Alignment)
	}
	if body.Models[1].Alignment.Status != "not-built" {
		t.Fatalf("missing alignment status = %q, want not-built", body.Models[1].Alignment.Status)
	}
}

func TestModelsEndpointReportsMissingTrainingManifest(t *testing.T) {
	app := testApp(t)
	response := httptest.NewRecorder()
	app.models(response, httptest.NewRequest(http.MethodGet, "/api/v1/models", nil))
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
}

func TestExperimentsArePaginatedAndDoNotExposeCommands(t *testing.T) {
	app := testApp(t)
	manifestDir := filepath.Join(app.dataDir, "manifests")
	if err := os.MkdirAll(manifestDir, 0o755); err != nil {
		t.Fatal(err)
	}
	journal := strings.Join([]string{
		`{"run_id":"11111111-1111-4111-8111-111111111111","experiment_id":"semantic-atlas","status":"running","event":"started","started_at":"2026-12-01T00:00:00Z","command":["--private-option=fixture-value"]}`,
		`{"run_id":"11111111-1111-4111-8111-111111111111","experiment_id":"semantic-atlas","status":"completed","event":"finished","started_at":"2026-12-01T00:00:00Z","ended_at":"2026-12-01T00:01:00Z","exit_code":0,"command":["--private-option=fixture-value"]}`,
		`{"run_id":"22222222-2222-4222-8222-222222222222","experiment_id":"training","status":"failed","event":"finished","started_at":"2026-12-02T00:00:00Z","ended_at":"2026-12-02T00:01:00Z","exit_code":1,"command":["uv","run"]}`,
		`not-json`,
	}, "\n")
	if err := os.WriteFile(filepath.Join(manifestDir, "research-runs.jsonl"), []byte(journal), 0o644); err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	app.experiments(response, httptest.NewRequest(http.MethodGet, "/api/v1/experiments?limit=1", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Runs   []experimentEvent `json:"runs"`
		Total  int               `json:"total"`
		Limit  int               `json:"limit"`
		Offset int               `json:"offset"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Total != 2 || body.Limit != 1 || len(body.Runs) != 1 || body.Runs[0].RunID != "22222222-2222-4222-8222-222222222222" || body.Runs[0].Status != "failed" {
		t.Fatalf("unexpected first page: %+v", body)
	}
	if strings.Contains(response.Body.String(), "fixture-value") || strings.Contains(response.Body.String(), "command") {
		t.Fatalf("run response exposed command arguments: %s", response.Body.String())
	}
	response = httptest.NewRecorder()
	app.experiments(response, httptest.NewRequest(http.MethodGet, "/api/v1/experiments?limit=1&offset=1", nil))
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusOK || len(body.Runs) != 1 || body.Runs[0].RunID != "11111111-1111-4111-8111-111111111111" || body.Runs[0].Status != "completed" {
		t.Fatalf("unexpected second page: status=%d body=%+v", response.Code, body)
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/experiments/11111111-1111-4111-8111-111111111111", nil)
	request.SetPathValue("id", "11111111-1111-4111-8111-111111111111")
	response = httptest.NewRecorder()
	app.experimentByID(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"status":"completed"`) || strings.Contains(response.Body.String(), "command") {
		t.Fatalf("experiment detail failed or exposed command data: status=%d body=%s", response.Code, response.Body.String())
	}
	request = httptest.NewRequest(http.MethodGet, "/api/v1/experiments/not-a-uuid", nil)
	request.SetPathValue("id", "not-a-uuid")
	response = httptest.NewRecorder()
	app.experimentByID(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("invalid experiment id status=%d, want 400", response.Code)
	}
}

func TestWordExpandsObservedZeroForPeriodWithNoHits(t *testing.T) {
	app := testApp(t)
	request := httptest.NewRequest("GET", "/api/v1/words/love", nil)
	request.SetPathValue("word", "love")
	response := httptest.NewRecorder()
	app.word(response, request)
	if response.Code != 200 {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Frequency []FrequencyPoint `json:"frequency"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Frequency) != 2 || body.Frequency[1].Count != 0 || body.Frequency[1].Tokens != 2000 {
		t.Fatalf("frequency did not preserve observed zero: %+v", body.Frequency)
	}
	if body.Frequency[0].PerMillion != 2000 {
		t.Fatalf("per-million normalization = %v, want 2000", body.Frequency[0].PerMillion)
	}
}

func TestWordIncludesDocumentBalancedAndBootstrapStatistics(t *testing.T) {
	app := testApp(t)
	path := filepath.Join(app.dataDir, "processed", "starter.json")
	fixture := `{"dataset":{"name":"fixture","profile":"test","books":[{"id":"1","title":"one","year":1450,"tokens":1000},{"id":"2","title":"two","year":1451,"tokens":1000},{"id":"3","title":"three","year":1452,"tokens":1000},{"id":"4","title":"four","year":1453,"tokens":1000},{"id":"5","title":"five","year":1454,"tokens":1000}]},"periods":[{"period":"1400s","tokens":5000,"books":5}],"analyses":{"bloom":{"counts":{"1400s":{"count":10,"books_containing":3}},"passages":[]}},"document_counts":{"bloom":[0,1,2,3,4]}}`
	if err := os.WriteFile(path, []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("GET", "/api/v1/words/bloom", nil)
	request.SetPathValue("word", "bloom")
	response := httptest.NewRecorder()
	app.word(response, request)
	if response.Code != 200 {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Frequency []FrequencyPoint `json:"frequency"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Frequency) != 1 {
		t.Fatalf("expected one frequency period, got %+v", body.Frequency)
	}
	point := body.Frequency[0]
	if point.BooksSampled != 5 || point.BookBalancedPerMillion == nil || *point.BookBalancedPerMillion != 2000 || point.Bootstrap95Low == nil || point.Bootstrap95High == nil || *point.Bootstrap95Low > 2000 || *point.Bootstrap95High < 2000 {
		t.Fatalf("document-level statistics were not returned: %+v", body.Frequency)
	}
}

func TestSearchReturnsSortedPrefixMatches(t *testing.T) {
	app := testApp(t)
	request := httptest.NewRequest("GET", "/api/v1/search?q=love", nil)
	response := httptest.NewRecorder()
	app.search(response, request)
	if response.Code != 200 {
		t.Fatalf("status = %d", response.Code)
	}
	if got := response.Body.String(); !strings.Contains(got, `"matches":["love","love story"]`) {
		t.Fatalf("prefix matches are missing or unordered: %s", got)
	}
}

func TestVocabularyRanksObservedUnigramChanges(t *testing.T) {
	app := testApp(t)
	path := filepath.Join(app.dataDir, "processed", "starter.json")
	fixture := `{"dataset":{"name":"synthetic-test-fixture","profile":"test","source":"local fixture","books":[{"id":"1","title":"A","year":1450,"tokens":1000},{"id":"2","title":"B","year":1480,"tokens":1000},{"id":"3","title":"C","year":1550,"tokens":2000}]},"periods":[{"period":"1400s","tokens":1000,"books":1},{"period":"1500s","tokens":2000,"books":2}],"analyses":{"bloom":{"counts":{"1400s":{"count":5,"books_containing":1},"1500s":{"count":20,"books_containing":2}},"passages":[]},"wither":{"counts":{"1400s":{"count":20,"books_containing":2},"1500s":{"count":5,"books_containing":1}},"passages":[]},"bloom phrase":{"counts":{"1400s":{"count":20,"books_containing":2},"1500s":{"count":2,"books_containing":1}},"passages":[]},"it":{"counts":{"1400s":{"count":20,"books_containing":2},"1500s":{"count":1,"books_containing":1}},"passages":[]}},"document_counts":{"bloom":[5,0,10],"wither":[10,10,5],"bloom phrase":[20,0,2],"it":[20,1,0]}}`
	if err := os.WriteFile(path, []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("GET", "/api/v1/vocabulary?direction=increasing&limit=1", nil)
	response := httptest.NewRecorder()
	app.vocabulary(response, request)
	if response.Code != 200 {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Results []VocabularyCandidate `json:"results"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Results) != 1 || body.Results[0].Word != "bloom" || body.Results[0].DeltaPerMillion != 5000 {
		t.Fatalf("unexpected increase ranking: %+v", body.Results)
	}
	request = httptest.NewRequest("GET", "/api/v1/vocabulary?direction=decreasing&limit=1", nil)
	response = httptest.NewRecorder()
	app.vocabulary(response, request)
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if response.Code != 200 || len(body.Results) != 1 || body.Results[0].Word != "wither" || body.Results[0].DeltaPerMillion != -17500 {
		t.Fatalf("unexpected decrease ranking: status=%d results=%+v", response.Code, body.Results)
	}
}

func TestVocabularyViewsUseSelectedPeriodsAndUniqueDocumentPrevalence(t *testing.T) {
	app := testApp(t)
	fixture := `{"dataset":{"name":"fixture","profile":"test","book_count":4,"books":[{"id":"a","title":"A","year":1450,"tokens":100},{"id":"b","title":"B","year":1490,"tokens":100},{"id":"c","title":"C","year":1520,"tokens":100},{"id":"d","title":"D","year":1620,"tokens":100}]},"periods":[{"period":"1400s","tokens":200,"books":2},{"period":"1500s","tokens":100,"books":1},{"period":"1600s","tokens":100,"books":1}],"analyses":{"bloom":{"counts":{"1400s":{"count":10,"books_containing":1},"1600s":{"count":20,"books_containing":1}},"passages":[]},"frost":{"counts":{"1500s":{"count":10,"books_containing":1},"1600s":{"count":30,"books_containing":1}},"passages":[]}},"document_counts":{"bloom":[1,0,0,5],"frost":[0,0,1,1]}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "starter.json"), []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/vocabulary?view=newly-observed&from=1400s&to=1600s&min_frequency=1", nil)
	response := httptest.NewRecorder()
	app.vocabulary(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		AvailablePeriods []Period              `json:"available_periods"`
		View             string                `json:"view"`
		Results          []VocabularyCandidate `json:"results"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.AvailablePeriods) != 3 || body.View != "newly-observed" || len(body.Results) != 2 || body.Results[0].Word != "frost" {
		t.Fatalf("unexpected corpus-scoped view: %+v", body)
	}
	if body.Results[0].DocumentPrevalence != 2 || body.Results[0].FirstPeriod != "1500s" || body.Results[0].SupportedPeriods != 2 {
		t.Fatalf("unique-book prevalence or observed periods are incorrect: %+v", body.Results[0])
	}
	request = httptest.NewRequest(http.MethodGet, "/api/v1/vocabulary?view=frequent&from=1500s&to=1600s&min_prevalence=3", nil)
	response = httptest.NewRecorder()
	app.vocabulary(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"results":[]`) {
		t.Fatalf("unique document prevalence filter failed: status=%d body=%s", response.Code, response.Body.String())
	}
	request = httptest.NewRequest(http.MethodGet, "/api/v1/vocabulary?view=period-distinctive&from=1500s&to=1500s", nil)
	response = httptest.NewRecorder()
	app.vocabulary(response, request)
	if response.Code != http.StatusUnprocessableEntity {
		t.Fatalf("single-period distinctiveness status = %d, want 422", response.Code)
	}
}

func TestWordCatalogFiltersPaginatesAndReturnsObservedPeriodRates(t *testing.T) {
	app := testApp(t)
	request := httptest.NewRequest(http.MethodGet, "/api/v1/words?q=love&type=phrase&period=1400s&min_count=1&limit=1", nil)
	response := httptest.NewRecorder()
	app.words(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Total   int                `json:"total"`
		Results []WordCatalogEntry `json:"results"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Total != 1 || len(body.Results) != 1 || body.Results[0].Word != "love story" || body.Results[0].Type != "phrase" || body.Results[0].TotalCount != 1 {
		t.Fatalf("unexpected phrase catalog result: %+v", body)
	}
	request = httptest.NewRequest(http.MethodGet, "/api/v1/words?q=love&type=unigram&limit=1", nil)
	response = httptest.NewRecorder()
	app.words(response, request)
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusOK || body.Total != 1 || len(body.Results) != 1 || body.Results[0].Word != "love" || len(body.Results[0].Frequency) != 2 || body.Results[0].Frequency[1].Tokens != 2000 {
		t.Fatalf("unexpected unigram catalog result: status=%d body=%+v", response.Code, body)
	}
}

func TestWordCatalogRejectsUnsupportedPeriodAndType(t *testing.T) {
	app := testApp(t)
	for _, target := range []string{"?period=1200s", "?type=author"} {
		response := httptest.NewRecorder()
		app.words(response, httptest.NewRequest(http.MethodGet, "/api/v1/words"+target, nil))
		if response.Code != http.StatusBadRequest {
			t.Errorf("query %q status = %d, want 400", target, response.Code)
		}
	}
}

func TestSemanticEndpointsReturnBoundedEvidenceAndInterpretation(t *testing.T) {
	app := semanticTestApp(t)
	tests := []struct {
		name    string
		path    string
		handler http.HandlerFunc
		check   func(*testing.T, map[string]any)
	}{
		{name: "neighbors", path: "/api/v1/words/bloom/neighbors?period=1400s&limit=1", handler: app.semanticNeighbors, check: func(t *testing.T, body map[string]any) {
			neighborhoods := body["neighborhoods"].([]any)
			neighbors := neighborhoods[0].(map[string]any)["neighbors"].([]any)
			if len(neighbors) != 1 || neighbors[0].(map[string]any)["word"] != "flower" {
				t.Fatalf("neighbors were not filtered and bounded: %#v", body)
			}
		}},
		{name: "trajectory", path: "/api/v1/words/bloom/trajectory", handler: app.semanticTrajectory, check: func(t *testing.T, body map[string]any) {
			if len(body["points"].([]any)) != 2 || !strings.Contains(body["projection"].(string), "not comparable") {
				t.Fatalf("trajectory lost points or projection caveat: %#v", body)
			}
		}},
		{name: "drift", path: "/api/v1/words/bloom/drift", handler: app.semanticDrift, check: func(t *testing.T, body map[string]any) {
			if len(body["drift"].([]any)) != 1 || !strings.Contains(body["inference_status"].(string), "insufficient") {
				t.Fatalf("drift result lost estimate or inference status: %#v", body)
			}
		}},
		{name: "reliability", path: "/api/v1/words/bloom/reliability", handler: app.semanticReliability, check: func(t *testing.T, body map[string]any) {
			controls := body["frequency_matched_controls"].(map[string]any)
			coverage := body["frequency_coverage"].([]any)
			sensitivity := body["sensitivity"].(map[string]any)
			seed := sensitivity["seed_stability"].(map[string]any)
			splitHalf := sensitivity["split_half_stability"].(map[string]any)
			if body["target_excluded_anchor_rmse_mean"] != 0.15 || len(coverage) != 1 || controls["status"] != "complete" || seed["status"] != "complete" || seed["target_diagnostics"] == nil || splitHalf["status"] != "not-built" || !strings.Contains(body["interpretation"].(string), "not calibrated") {
				t.Fatalf("reliability diagnostics missing caveats: %#v", body)
			}
		}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, test.path, nil)
			request.SetPathValue("word", "bloom")
			response := httptest.NewRecorder()
			test.handler(response, request)
			if response.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
			}
			var body map[string]any
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body["compatibility_status"] != "complete" || body["model"] != "word2vec-skipgram" {
				t.Fatalf("semantic provenance is missing: %#v", body)
			}
			test.check(t, body)
		})
	}
}

func TestSemanticReliabilityDoesNotServeStaleSensitivityData(t *testing.T) {
	app := semanticTestApp(t)
	seedPath := filepath.Join(app.dataDir, "processed", "semantic-seed-stability.json")
	staleSeed := `{"dataset_fingerprint":"old-fingerprint","model":"word2vec-skipgram","words":{"bloom":{"sensitive_values":[1,2,3]}}}`
	if err := os.WriteFile(seedPath, []byte(staleSeed), 0o644); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/words/bloom/reliability", nil)
	request.SetPathValue("word", "bloom")
	response := httptest.NewRecorder()
	app.semanticReliability(response, request)
	var body struct {
		Sensitivity map[string]map[string]any `json:"sensitivity"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	seed := body.Sensitivity["seed_stability"]
	if response.Code != http.StatusOK || seed["status"] != "stale" || seed["target_diagnostics"] != nil {
		t.Fatalf("stale sensitivity data was exposed: status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestSemanticEndpointRejectsStaleAtlasFingerprint(t *testing.T) {
	app := semanticTestApp(t)
	path := filepath.Join(app.dataDir, "processed", "semantic-atlas.json")
	contents, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	contents = []byte(strings.Replace(string(contents), "semantic-test-fingerprint", "old-fingerprint", 1))
	if err := os.WriteFile(path, contents, 0o644); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/words/bloom/drift", nil)
	request.SetPathValue("word", "bloom")
	response := httptest.NewRecorder()
	app.semanticDrift(response, request)
	if response.Code != http.StatusServiceUnavailable || !strings.Contains(response.Body.String(), "does not match") {
		t.Fatalf("stale semantic atlas was served: status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestCorpusSummaryRetainsBookProvenance(t *testing.T) {
	app := testApp(t)
	path := filepath.Join(app.dataDir, "processed", "starter.json")
	fixture := `{"dataset":{"name":"PG-19","profile":"test","source":"google-deepmind/pg19","revision":"fixture revision","sample_rule":"fixture sample","metadata_sha256":"metadata-checksum","dataset_fingerprint":"sample-checksum","generated_at":"2026-12-01T00:00:00Z","date_note":"test coverage","book_count":1,"token_count":10,"books":[{"id":"123","title":"A test book","year":1450,"split":"train","source_url":"https://www.gutenberg.org/ebooks/123","sha256":"book-checksum","tokens":10}]},"periods":[],"analyses":{}}`
	if err := os.WriteFile(path, []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("GET", "/api/v1/corpus", nil)
	response := httptest.NewRecorder()
	app.corpusSummary(response, request)
	if response.Code != 200 {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Dataset Dataset `json:"dataset"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Dataset.Revision != "fixture revision" || len(body.Dataset.Books) != 1 || body.Dataset.Books[0].SHA256 != "book-checksum" || body.Dataset.Books[0].Tokens != 10 || body.Dataset.Books[0].SourceURL == "" {
		t.Fatalf("corpus summary lost provenance: %+v", body.Dataset)
	}
}

func TestCorpusPeriodsReturnsObservedCoverageOnly(t *testing.T) {
	app := testApp(t)
	response := httptest.NewRecorder()
	app.corpusPeriods(response, httptest.NewRequest(http.MethodGet, "/api/v1/corpus/periods", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Granularity string   `json:"granularity"`
		Periods     []Period `json:"periods"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Granularity != "publication century" || len(body.Periods) != 2 || body.Periods[0].Period != "1400s" || body.Periods[1].Period != "1500s" {
		t.Fatalf("unexpected observed period coverage: %+v", body)
	}
}

func TestPeriodForYearSupportsConfiguredFrequencyWidths(t *testing.T) {
	cases := []struct {
		year, width int
		want        string
	}{
		{1507, 1, "1507"},
		{1507, 10, "1500s"},
		{1507, 25, "1500-1524"},
		{1507, 50, "1500-1549"},
		{1507, 100, "1500s"},
		{1507, 0, "1500s"},
	}
	for _, test := range cases {
		if got := periodForYear(test.year, test.width); got != test.want {
			t.Errorf("periodForYear(%d, %d) = %q, want %q", test.year, test.width, got, test.want)
		}
	}
}

func TestCorpusPeriodsReportsConfiguredGranularity(t *testing.T) {
	app := testApp(t)
	path := filepath.Join(app.dataDir, "processed", "starter.json")
	contents := `{"dataset":{"name":"fixture","profile":"test","frequency_period_width_years":10,"books":[]},"periods":[{"period":"1500s","tokens":20,"books":2}],"analyses":{}}`
	if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	app.corpusPeriods(response, httptest.NewRequest(http.MethodGet, "/api/v1/corpus/periods", nil))
	var body struct {
		Granularity string `json:"granularity"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Granularity != "publication decade" {
		t.Fatalf("granularity = %q, want publication decade", body.Granularity)
	}
}

func TestWordReturnsNotFoundForUnindexedTerm(t *testing.T) {
	app := testApp(t)
	request := httptest.NewRequest("GET", "/api/v1/words/ghost", nil)
	request.SetPathValue("word", "ghost")
	response := httptest.NewRecorder()
	app.word(response, request)
	if response.Code != 404 {
		t.Fatalf("status = %d, want 404", response.Code)
	}
}

func TestWordFrequencyRouteKeepsObservedZeroPeriodsAndOmitsPassages(t *testing.T) {
	app := testApp(t)
	request := httptest.NewRequest(http.MethodGet, "/api/v1/words/love/frequency?period=1500s", nil)
	request.SetPathValue("word", "love")
	response := httptest.NewRecorder()
	app.wordFrequency(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Period    string           `json:"period"`
		Frequency []FrequencyPoint `json:"frequency"`
		Dataset   map[string]any   `json:"dataset"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Period != "1500s" || len(body.Frequency) != 1 || body.Frequency[0].Period != "1500s" || body.Frequency[0].Count != 0 || body.Frequency[0].Tokens != 2000 || body.Frequency[0].PerMillion != 0 {
		t.Fatalf("observed zero period was not preserved: %+v", body)
	}
	if _, ok := body.Dataset["dataset_fingerprint"]; !ok || strings.Contains(response.Body.String(), "passages") {
		t.Fatalf("frequency response omitted provenance or included passage data: %s", response.Body.String())
	}
	request = httptest.NewRequest(http.MethodGet, "/api/v1/words/love/frequency?period=1200s", nil)
	request.SetPathValue("word", "love")
	response = httptest.NewRecorder()
	app.wordFrequency(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("unknown period status=%d, want 400", response.Code)
	}
}

func TestWordFrequencyRouteCanQueryVerifiedPartialCorpusStatistics(t *testing.T) {
	app := testApp(t)
	checkpointDir := filepath.Join(app.dataDir, "intermediate", "full-statistics")
	if err := os.MkdirAll(checkpointDir, 0o755); err != nil {
		t.Fatal(err)
	}
	checkpoint := filepath.Join(checkpointDir, "fixture.sqlite")
	db, err := sql.Open("sqlite", checkpoint)
	if err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`CREATE TABLE run_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL)`,
		`CREATE TABLE books(book_id TEXT PRIMARY KEY,title TEXT,reported_year INTEGER,period TEXT,split TEXT,source_sha256 TEXT,token_count INTEGER)`,
		`CREATE TABLE document_counts(book_id TEXT,period TEXT,term TEXT,count INTEGER,PRIMARY KEY(book_id,term))`,
		`CREATE INDEX document_counts_period_term ON document_counts(period,term,book_id)`,
	} {
		if _, err := db.Exec(statement); err != nil {
			db.Close()
			t.Fatalf("%s: %v", statement, err)
		}
	}
	for _, statement := range []string{
		`INSERT INTO run_metadata VALUES('fingerprint','partial-fixture'),('schema_version','2')`,
		`INSERT INTO books VALUES('1','One',1450,'1400s','train','sha-1',100)`,
		`INSERT INTO books VALUES('2','Two',1550,'1500s','train','sha-2',100)`,
		`INSERT INTO books VALUES('3','Three',1560,'1500s','train','sha-3',100)`,
		`INSERT INTO document_counts VALUES('1','1400s','love',2)`,
		`INSERT INTO document_counts VALUES('2','1500s','love',3)`,
	} {
		if _, err := db.Exec(statement); err != nil {
			db.Close()
			t.Fatal(err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	manifest := `{"schema_version":2,"profile":"partial-corpus","complete":false,"dataset_fingerprint":"partial-fixture","metadata_sha256":"metadata-sha","generated_at":"2026-12-03T00:00:00Z","checkpoint":"data/intermediate/full-statistics/fixture.sqlite","summary":{"metadata_identifier_count":4,"eligible_book_count":3,"eligible_token_count":300,"excluded_record_count":1},"periods":[{"period":"1400s","books":1,"tokens":100},{"period":"1500s","books":2,"tokens":200}],"excluded_records":[{"id":"41859","reason":"ingestion status: failed"}]}`
	manifestPath := filepath.Join(app.dataDir, "processed", "full-statistics", "partial-corpus-fixture", "manifest.json")
	if err := os.MkdirAll(filepath.Dir(manifestPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manifestPath, []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}

	request := httptest.NewRequest(http.MethodGet, "/api/v1/words/love/frequency?profile=partial-corpus", nil)
	request.SetPathValue("word", "love")
	response := httptest.NewRecorder()
	app.wordFrequency(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var body struct {
		Frequency []FrequencyPoint `json:"frequency"`
		Dataset   struct {
			Profile    string `json:"profile"`
			Complete   bool   `json:"complete"`
			BookCount  int    `json:"book_count"`
			TokenCount int64  `json:"token_count"`
			Excluded   []struct {
				ID string `json:"id"`
			} `json:"excluded_records"`
		} `json:"dataset"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Dataset.Profile != "partial-corpus" || body.Dataset.Complete || body.Dataset.BookCount != 3 || body.Dataset.TokenCount != 300 || len(body.Dataset.Excluded) != 1 || body.Dataset.Excluded[0].ID != "41859" {
		t.Fatalf("partial profile provenance was not preserved: %+v", body.Dataset)
	}
	if len(body.Frequency) != 2 || body.Frequency[0].Count != 2 || body.Frequency[0].BooksContaining != 1 || body.Frequency[0].PerMillion != 20000 || body.Frequency[1].Count != 3 || body.Frequency[1].BooksContaining != 1 || body.Frequency[1].PerMillion != 15000 {
		t.Fatalf("partial frequency series was incorrect: %+v", body.Frequency)
	}
	if !strings.Contains(response.Body.String(), "not complete PG-19 coverage") || strings.Contains(response.Body.String(), "passages") {
		t.Fatalf("partial scope disclosure or response contents are wrong: %s", response.Body.String())
	}
}

func TestAuthorPrevalenceCountsDistinctCatalogedAuthorsAndExcludesEditors(t *testing.T) {
	books := []SourceBook{
		{ID: "1", Year: 1550, Authors: []BibliographicAuthor{
			{ID: "a", Role: "author"}, {ID: "b", Role: "author"}, {ID: "editor", Role: "editor"},
		}},
		{ID: "2", Year: 1590, Authors: []BibliographicAuthor{
			{ID: "a", Role: "author"}, {ID: "c", Role: "author"},
		}},
		{ID: "3", Year: 1650, Authors: []BibliographicAuthor{{ID: "d", Role: "author"}}},
	}
	statistics := authorPrevalenceForPeriod("1500s", 100, books, []int{1, 0, 1}, true)
	if statistics.Status == "" || statistics.Sampled != 3 || statistics.Containing != 2 || statistics.Prevalence == nil || *statistics.Prevalence != 2.0/3.0 {
		t.Fatalf("author prevalence did not count unique catalog authors within the period: %+v", statistics)
	}
	if unavailable := authorPrevalenceForPeriod("1600s", 100, books, []int{1, 0}, true); unavailable.Prevalence != nil || unavailable.Status == "" {
		t.Fatalf("inconsistent document counts must remain explicitly unavailable: %+v", unavailable)
	}
}

func TestVocabularyResponseIncludesSelectedRangeAuthorPrevalence(t *testing.T) {
	app := testApp(t)
	fixture := `{"dataset":{"name":"fixture","profile":"test","frequency_period_width_years":100,"bibliographic_metadata_sha256":"catalog-sha","books":[{"id":"1","title":"A","year":1450,"tokens":100,"authors":[{"id":"author-a","role":"author"},{"id":"editor-x","role":"editor"}]},{"id":"2","title":"B","year":1550,"tokens":100,"authors":[{"id":"author-a","role":"author"},{"id":"author-b","role":"author"}]},{"id":"3","title":"C","year":1650,"tokens":100,"authors":[{"id":"author-c","role":"author"}]}]},"periods":[{"period":"1400s","tokens":100,"books":1},{"period":"1500s","tokens":100,"books":1},{"period":"1600s","tokens":100,"books":1}],"analyses":{"rose":{"counts":{"1400s":{"count":5,"books_containing":1},"1500s":{"count":0,"books_containing":0},"1600s":{"count":5,"books_containing":1}}}},"document_counts":{"rose":[1,0,1]}}`
	if err := os.WriteFile(filepath.Join(app.dataDir, "processed", "starter.json"), []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/vocabulary?view=frequent&from=1400s&to=1600s&min_frequency=1", nil)
	response := httptest.NewRecorder()
	app.vocabulary(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Results []VocabularyCandidate `json:"results"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Results) != 1 || body.Results[0].AuthorPrevalence.Sampled != 3 || body.Results[0].AuthorPrevalence.Containing != 2 || body.Results[0].AuthorPrevalence.Prevalence == nil || *body.Results[0].AuthorPrevalence.Prevalence != 2.0/3.0 {
		t.Fatalf("vocabulary result omitted distinct author prevalence: %+v", body.Results)
	}
}

func TestCompareRouteReturnsAlignedFrequencySeries(t *testing.T) {
	app := testApp(t)
	request := httptest.NewRequest(http.MethodPost, "/api/v1/compare", strings.NewReader(`{"words":[" LOVE ","nature"],"periods":["1500s"]}`))
	response := httptest.NewRecorder()
	app.compare(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Periods []Period        `json:"periods"`
		Series  []compareSeries `json:"series"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Periods) != 1 || body.Periods[0].Period != "1500s" || len(body.Series) != 2 {
		t.Fatalf("comparison period or series count is incorrect: %+v", body)
	}
	if body.Series[0].Word != "love" || body.Series[1].Word != "nature" || len(body.Series[0].Frequency) != 1 || body.Series[0].Frequency[0].Period != "1500s" || body.Series[0].Frequency[0].Count != 0 {
		t.Fatalf("comparison did not preserve normalized terms and observed zeros: %+v", body.Series)
	}
	if strings.Contains(response.Body.String(), "passages") {
		t.Fatalf("comparison response unexpectedly included passage payloads: %s", response.Body.String())
	}
}

func TestCompareRouteRejectsInvalidAndOversizedRequests(t *testing.T) {
	app := testApp(t)
	cases := []struct {
		name string
		body string
		want int
	}{
		{name: "duplicate", body: `{"words":["love","LOVE"]}`, want: http.StatusBadRequest},
		{name: "unsupported word", body: `{"words":["love","unknown"]}`, want: http.StatusNotFound},
		{name: "unsupported period", body: `{"words":["love","nature"],"periods":["1200s"]}`, want: http.StatusBadRequest},
		{name: "unknown field", body: `{"words":["love","nature"],"sql":"select 1"}`, want: http.StatusBadRequest},
		{name: "too many words", body: `{"words":["a","b","c","d","e"]}`, want: http.StatusBadRequest},
		{name: "oversized", body: `{"words":["love","nature"],"pad":"` + strings.Repeat("x", 4100) + `"}`, want: http.StatusRequestEntityTooLarge},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			response := httptest.NewRecorder()
			app.compare(response, httptest.NewRequest(http.MethodPost, "/api/v1/compare", strings.NewReader(test.body)))
			if response.Code != test.want {
				t.Fatalf("status = %d, want %d; body=%s", response.Code, test.want, response.Body.String())
			}
		})
	}
}

func TestCollocationsUseSentenceWindowAndReturnSourceEvidence(t *testing.T) {
	app := testApp(t)
	corpusPath := filepath.Join(app.dataDir, "processed", "starter.json")
	fixture := `{"dataset":{"name":"synthetic-test-fixture","profile":"test","source":"local fixture","books":[{"id":"1","title":"Test book","year":1450,"split":"train"}]},"periods":[{"period":"1400s","tokens":11,"books":1}],"analyses":{"love":{"counts":{"1400s":{"count":2,"books_containing":1}},"passages":[]}}}`
	if err := os.WriteFile(corpusPath, []byte(fixture), 0o644); err != nil {
		t.Fatal(err)
	}
	raw := filepath.Join(app.dataDir, "raw", "pg19", "train")
	if err := os.MkdirAll(raw, 0o755); err != nil {
		t.Fatal(err)
	}
	text := "Love brings hope today.\nLove brings hope tomorrow.\nHope returns again."
	if err := os.WriteFile(filepath.Join(raw, "1.txt"), []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("GET", "/api/v1/words/love/collocations?period=1400s", nil)
	request.SetPathValue("word", "love")
	response := httptest.NewRecorder()
	app.collocations(response, request)
	if response.Code != 200 {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Periods []CollocationPeriod `json:"periods"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Periods) != 1 || body.Periods[0].WordSentences != 2 {
		t.Fatalf("unexpected period counts: %+v", body.Periods)
	}
	for _, result := range body.Periods[0].Collocations {
		if result.Word == "hope" {
			if result.CooccurrenceSentences != 2 || result.BooksContaining != 1 || len(result.Evidence) == 0 || result.PMI != 0 || result.NormalizedPMI != 0 {
				t.Fatalf("unexpected supported association: %+v", result)
			}
			return
		}
	}
	t.Fatal("expected 'hope' as a collocation with source evidence")
}

func TestCollocationsRejectOutOfRangeWindow(t *testing.T) {
	app := testApp(t)
	request := httptest.NewRequest("GET", "/api/v1/words/love/collocations?window=21", nil)
	request.SetPathValue("word", "love")
	response := httptest.NewRecorder()
	app.collocations(response, request)
	if response.Code != 400 {
		t.Fatalf("status = %d, want 400", response.Code)
	}
}

func TestConcordanceSearchHandlesPhrasesAndOffsetPagination(t *testing.T) {
	app := testApp(t)
	corpusPath := filepath.Join(app.dataDir, "processed", "starter.json")
	text := "Love brings hope today. Natural philosophy shaped inquiry. Natural  philosophy changed how people wrote."
	passages := []Passage{}
	tokens := map[string][]int{}
	for _, sentence := range []string{"Love brings hope today.", "Natural philosophy shaped inquiry.", "Natural  philosophy changed how people wrote."} {
		start := strings.Index(text, sentence)
		passageIndex := len(passages)
		passages = append(passages, Passage{PassageID: fmt.Sprintf("pg19:1:%d-%d", start, start+len(sentence)), BookID: "1", Title: "Test book", Year: 1450, Text: sentence, OriginalStartByte: start, OriginalEndByte: start + len(sentence)})
		for _, token := range sentenceTokens(sentence) {
			if ids := tokens[token]; len(ids) == 0 || ids[len(ids)-1] != passageIndex {
				tokens[token] = append(tokens[token], passageIndex)
			}
		}
	}
	fixture, err := json.Marshal(map[string]any{
		"dataset": map[string]any{"name": "synthetic-test-fixture", "profile": "test", "source": "local fixture", "dataset_fingerprint": "test-fingerprint", "books": []SourceBook{{ID: "1", Title: "Test book", Year: 1450, Split: "train"}}},
		"periods": []Period{{Period: "1400s", Tokens: 13, Books: 1}}, "analyses": map[string]any{},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(corpusPath, fixture, 0o644); err != nil {
		t.Fatal(err)
	}
	indexBytes, err := json.Marshal(ConcordanceIndex{SchemaVersion: 1, DatasetFingerprint: "test-fingerprint", Passages: passages, Tokens: tokens})
	if err != nil {
		t.Fatal(err)
	}
	indexDir := filepath.Join(app.dataDir, "indexes")
	if err := os.MkdirAll(indexDir, 0o755); err != nil {
		t.Fatal(err)
	}
	indexFile, err := os.Create(filepath.Join(indexDir, "concordance.json.gz"))
	if err != nil {
		t.Fatal(err)
	}
	writer := gzip.NewWriter(indexFile)
	if _, err := writer.Write(indexBytes); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := indexFile.Close(); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("GET", "/api/v1/concordance?q=natural+philosophy&limit=1&context=20", nil)
	response := httptest.NewRecorder()
	app.concordance(response, request)
	if response.Code != 200 {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var first struct {
		Results []Passage `json:"results"`
		HasMore bool      `json:"has_more"`
		Context int       `json:"context"`
		Dataset struct {
			Name    string `json:"name"`
			Profile string `json:"profile"`
		} `json:"dataset"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &first); err != nil {
		t.Fatal(err)
	}
	if len(first.Results) != 1 || !first.HasMore || !strings.Contains(strings.ToLower(first.Results[0].Text), "natural philosophy") || first.Dataset.Name != "synthetic-test-fixture" || first.Dataset.Profile != "test" || first.Context != 20 {
		t.Fatalf("unexpected first page: %+v", first)
	}
	request = httptest.NewRequest("GET", "/api/v1/concordance?q=natural+philosophy&limit=1&offset=1", nil)
	response = httptest.NewRecorder()
	app.concordance(response, request)
	var second struct {
		Results []Passage `json:"results"`
		HasMore bool      `json:"has_more"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &second); err != nil {
		t.Fatal(err)
	}
	if response.Code != 200 || len(second.Results) != 1 || second.HasMore {
		t.Fatalf("unexpected second page: status=%d body=%+v", response.Code, second)
	}
	request = httptest.NewRequest("GET", "/api/v1/concordance?q=nat&mode=prefix&context=20", nil)
	response = httptest.NewRecorder()
	app.concordance(response, request)
	var prefix struct {
		Results []Passage `json:"results"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &prefix); err != nil {
		t.Fatal(err)
	}
	if response.Code != 200 || len(prefix.Results) != 2 || prefix.Results[0].MatchText != "Natural" || !strings.Contains(prefix.Results[0].ContextRight, "philosophy") {
		t.Fatalf("prefix search status=%d results=%d body=%s", response.Code, len(prefix.Results), response.Body.String())
	}
	request = httptest.NewRequest("GET", "/api/v1/concordance?q=natural&mode=word&case_sensitive=true", nil)
	response = httptest.NewRecorder()
	app.concordance(response, request)
	var sensitive struct {
		Results []Passage `json:"results"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &sensitive); err != nil {
		t.Fatal(err)
	}
	if response.Code != 200 || len(sensitive.Results) != 0 {
		t.Fatalf("case-sensitive search status=%d results=%d", response.Code, len(sensitive.Results))
	}
	request = httptest.NewRequest("GET", "/api/v1/concordance?q=natural&mode=word&year_from=1500", nil)
	response = httptest.NewRecorder()
	app.concordance(response, request)
	var dated struct {
		Results []Passage `json:"results"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &dated); err != nil {
		t.Fatal(err)
	}
	if response.Code != 200 || len(dated.Results) != 0 {
		t.Fatalf("year filter status=%d results=%d", response.Code, len(dated.Results))
	}
}

func TestConcordanceIndexRejectsStaleDatasetFingerprint(t *testing.T) {
	app := testApp(t)
	indexDirectory := filepath.Join(app.dataDir, "indexes")
	if err := os.MkdirAll(indexDirectory, 0o755); err != nil {
		t.Fatal(err)
	}
	file, err := os.Create(filepath.Join(indexDirectory, "concordance.json.gz"))
	if err != nil {
		t.Fatal(err)
	}
	writer := gzip.NewWriter(file)
	if _, err := writer.Write([]byte(`{"schema_version":1,"dataset_fingerprint":"stale","passages":[{"book_id":"1","text":"love"}],"tokens":{"love":[0]}}`)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := app.loadConcordanceIndex("active"); err == nil || !strings.Contains(err.Error(), "fingerprint") {
		t.Fatalf("stale index should be rejected, error=%v", err)
	}
}
