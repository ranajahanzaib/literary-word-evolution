package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type SourceBook struct {
	ID                       string                `json:"id"`
	Title                    string                `json:"title"`
	Year                     int                   `json:"year"`
	Split                    string                `json:"split"`
	SourceURL                string                `json:"source_url"`
	SHA256                   string                `json:"sha256"`
	Tokens                   int64                 `json:"tokens"`
	GutenbergTitle           string                `json:"gutenberg_title,omitempty"`
	GutenbergIssued          string                `json:"gutenberg_issued,omitempty"`
	Authors                  []BibliographicAuthor `json:"authors,omitempty"`
	Languages                []string              `json:"languages,omitempty"`
	Subjects                 []string              `json:"subjects,omitempty"`
	LibraryOfCongressClasses []string              `json:"library_of_congress_classes,omitempty"`
	Bookshelves              []string              `json:"bookshelves,omitempty"`
	MATTR1000                *float64              `json:"mattr_1000,omitempty"`
}

type BibliographicAuthor struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Role        string `json:"role"`
	CatalogRole string `json:"catalog_role"`
}

type Dataset struct {
	Name                        string       `json:"name"`
	Profile                     string       `json:"profile"`
	Source                      string       `json:"source"`
	Revision                    string       `json:"revision"`
	MetadataSHA                 string       `json:"metadata_sha256"`
	BibliographicMetadataSHA    string       `json:"bibliographic_metadata_sha256"`
	BibliographicMetadataSource string       `json:"bibliographic_metadata_source"`
	DatasetFingerprint          string       `json:"dataset_fingerprint"`
	GeneratedAt                 string       `json:"generated_at"`
	SampleRule                  string       `json:"sample_rule"`
	FrequencyPeriodWidthYears   int          `json:"frequency_period_width_years"`
	RequestedYearRange          YearRange    `json:"requested_year_range"`
	ObservedDateRange           YearRange    `json:"observed_date_range"`
	DateNote                    string       `json:"date_note"`
	BookCount                   int          `json:"book_count"`
	TokenCount                  int64        `json:"token_count"`
	Books                       []SourceBook `json:"books"`
}

type YearRange struct {
	From *int `json:"from"`
	To   *int `json:"to"`
}

type Period struct {
	Period string `json:"period"`
	Tokens int64  `json:"tokens"`
	Books  int    `json:"books"`
}

type Counts struct {
	Count           int `json:"count"`
	BooksContaining int `json:"books_containing"`
}

type RawAnalysis struct {
	Counts   map[string]Counts `json:"counts"`
	Passages []Passage         `json:"passages"`
}

type FrequencyStatistics struct {
	BooksSampled           int      `json:"books_sampled,omitempty"`
	BookBalancedPerMillion *float64 `json:"book_balanced_per_million,omitempty"`
	Bootstrap95Low         *float64 `json:"bootstrap_95_low,omitempty"`
	Bootstrap95High        *float64 `json:"bootstrap_95_high,omitempty"`
	UncertaintyStatus      string   `json:"uncertainty_status,omitempty"`
}

type Passage struct {
	PassageID         string `json:"passage_id,omitempty"`
	BookID            string `json:"book_id"`
	Title             string `json:"title"`
	Year              int    `json:"year"`
	Text              string `json:"text"`
	ContextLeft       string `json:"context_left,omitempty"`
	MatchText         string `json:"match_text,omitempty"`
	ContextRight      string `json:"context_right,omitempty"`
	OriginalStartByte int    `json:"original_start_byte,omitempty"`
	OriginalEndByte   int    `json:"original_end_byte,omitempty"`
}

type Corpus struct {
	Dataset        Dataset                `json:"dataset"`
	Periods        []Period               `json:"periods"`
	Analyses       map[string]RawAnalysis `json:"analyses"`
	DocumentCounts map[string][]int       `json:"document_counts"`
}

type ConcordanceIndex struct {
	SchemaVersion      int              `json:"schema_version"`
	DatasetFingerprint string           `json:"dataset_fingerprint"`
	Passages           []Passage        `json:"passages"`
	Tokens             map[string][]int `json:"tokens"`
}

type FrequencyPoint struct {
	Period                 string   `json:"period"`
	Count                  int      `json:"count"`
	Tokens                 int64    `json:"tokens"`
	BooksContaining        int      `json:"books_containing"`
	PerMillion             float64  `json:"per_million"`
	AuthorsSampled         int      `json:"authors_sampled,omitempty"`
	AuthorsContaining      int      `json:"authors_containing,omitempty"`
	AuthorPrevalence       *float64 `json:"author_prevalence,omitempty"`
	AuthorPrevalenceStatus string   `json:"author_prevalence_status,omitempty"`
	BooksSampled           int      `json:"books_sampled,omitempty"`
	BookBalancedPerMillion *float64 `json:"book_balanced_per_million,omitempty"`
	Bootstrap95Low         *float64 `json:"bootstrap_95_low,omitempty"`
	Bootstrap95High        *float64 `json:"bootstrap_95_high,omitempty"`
	UncertaintyStatus      string   `json:"uncertainty_status,omitempty"`
}

type WordCatalogEntry struct {
	Word                 string           `json:"word"`
	Type                 string           `json:"type"`
	TotalCount           int64            `json:"total_count"`
	BookPeriodPrevalence int              `json:"book_period_prevalence"`
	Frequency            []FrequencyPoint `json:"frequency"`
}

type compareRequest struct {
	Words   []string `json:"words"`
	Periods []string `json:"periods,omitempty"`
}

type compareSeries struct {
	Word      string           `json:"word"`
	Frequency []FrequencyPoint `json:"frequency"`
}

type wordCatalogCandidate struct {
	word       string
	kind       string
	count      int64
	prevalence int
}

type VocabularyCandidate struct {
	Word                 string                     `json:"word"`
	Frequency            []FrequencyPoint           `json:"frequency"`
	TotalCount           int                        `json:"total_count"`
	BookPeriodPrevalence int                        `json:"book_period_prevalence"`
	DocumentPrevalence   int                        `json:"document_prevalence"`
	SupportedPeriods     int                        `json:"supported_periods"`
	FirstPeriod          string                     `json:"first_period"`
	LastPeriod           string                     `json:"last_period"`
	PeakPeriod           string                     `json:"peak_period"`
	FirstPerMillion      float64                    `json:"first_per_million"`
	LastPerMillion       float64                    `json:"last_per_million"`
	DeltaPerMillion      float64                    `json:"delta_per_million"`
	Distinctiveness      float64                    `json:"distinctiveness"`
	AuthorPrevalence     authorPrevalenceStatistics `json:"author_prevalence"`
}

type WordAnalysis struct {
	Frequency []FrequencyPoint `json:"frequency"`
	Passages  []Passage        `json:"passages"`
}

type Collocation struct {
	Word                  string    `json:"word"`
	CooccurrenceSentences int       `json:"cooccurrence_sentences"`
	WordSentences         int       `json:"word_sentences"`
	ContextWordSentences  int       `json:"context_word_sentences"`
	PMI                   float64   `json:"pmi"`
	PositivePMI           float64   `json:"positive_pmi"`
	NormalizedPMI         float64   `json:"normalized_pmi"`
	BooksContaining       int       `json:"books_containing"`
	LeftPairs             int       `json:"left_pairs,omitempty"`
	RightPairs            int       `json:"right_pairs,omitempty"`
	LogLikelihood         float64   `json:"log_likelihood,omitempty"`
	Evidence              []Passage `json:"evidence"`
}

type CollocationPeriod struct {
	Period        string        `json:"period"`
	WindowTokens  int           `json:"window_tokens"`
	SentenceCount int           `json:"sentence_count"`
	WordSentences int           `json:"word_sentences"`
	Collocations  []Collocation `json:"collocations"`
}

type App struct {
	dataDir          string
	mu               sync.RWMutex
	corpus           *Corpus
	mtime            time.Time
	concordanceIndex *ConcordanceIndex
	indexMtime       time.Time
	fullConcordance  *FullConcordance
}

type trainingManifest struct {
	DatasetFingerprint    string             `json:"dataset_fingerprint"`
	GeneratedAt           string             `json:"generated_at"`
	Configuration         map[string]any     `json:"configuration"`
	NumericalBackendCheck map[string]any     `json:"numerical_backend_check"`
	Reproducibility       string             `json:"reproducibility"`
	Runs                  []modelTrainingRun `json:"runs"`
}

type modelTrainingRun struct {
	Model           string  `json:"model"`
	Period          string  `json:"period"`
	Books           int     `json:"books"`
	Tokens          int64   `json:"tokens"`
	VocabularySize  int     `json:"vocabulary_size"`
	TrainingSeconds float64 `json:"training_seconds"`
}

type alignmentManifest struct {
	Model              string                `json:"model"`
	ReferencePeriod    string                `json:"reference_period"`
	DatasetFingerprint string                `json:"dataset_fingerprint"`
	GeneratedAt        string                `json:"generated_at"`
	AnchorWords        []string              `json:"anchor_words"`
	Diagnostics        []alignmentDiagnostic `json:"diagnostics"`
	Interpretation     string                `json:"interpretation"`
}

type alignmentDiagnostic struct {
	Period                string  `json:"period"`
	AnchorCount           int     `json:"anchor_count"`
	AlignmentRMSE         float64 `json:"alignment_rmse"`
	AlignedVocabularySize int     `json:"aligned_vocabulary_size"`
	Reference             bool    `json:"reference"`
}

type semanticAtlasArtifact struct {
	DatasetFingerprint string                     `json:"dataset_fingerprint"`
	Model              string                     `json:"model"`
	ReferencePeriod    string                     `json:"reference_period"`
	GeneratedAt        string                     `json:"generated_at"`
	Limitations        string                     `json:"limitations"`
	Words              map[string]json.RawMessage `json:"words"`
}

type semanticLookup struct {
	Dataset             map[string]string
	Periods             []Period
	Model               string
	ReferencePeriod     string
	GeneratedAt         string
	CompatibilityStatus string
	Analysis            json.RawMessage
}

type semanticPoint struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type semanticNeighbor struct {
	Word             string        `json:"word"`
	CosineSimilarity float64       `json:"cosine_similarity"`
	Count            int           `json:"count"`
	Position         semanticPoint `json:"position"`
}

type semanticNeighborhood struct {
	Period     string             `json:"period"`
	Neighbors  []semanticNeighbor `json:"neighbors"`
	Trajectory semanticPoint      `json:"trajectory"`
}

type semanticDrift struct {
	From               string  `json:"from"`
	To                 string  `json:"to"`
	CosineDisplacement float64 `json:"cosine_displacement"`
	NeighborTurnover   float64 `json:"neighbor_turnover"`
	SharedNeighbors    int     `json:"shared_neighbors"`
}

type semanticWordRecord struct {
	Frequency                    []map[string]any       `json:"frequency"`
	Neighborhoods                []semanticNeighborhood `json:"neighborhoods"`
	Drift                        []semanticDrift        `json:"drift"`
	InferenceStatus              string                 `json:"inference_status"`
	TargetExcludedAnchorRMSEMean float64                `json:"target_excluded_anchor_rmse_mean"`
	FrequencyMatchedControls     json.RawMessage        `json:"frequency_matched_controls"`
}

type semanticSensitivityArtifact struct {
	DatasetFingerprint          string                     `json:"dataset_fingerprint"`
	Model                       string                     `json:"model"`
	GeneratedAt                 string                     `json:"generated_at"`
	Interpretation              string                     `json:"interpretation"`
	Words                       map[string]json.RawMessage `json:"words"`
	CandidateWords              []string                   `json:"candidate_words"`
	NeighborJaccardAcrossHalves json.RawMessage            `json:"neighbor_jaccard_across_halves"`
	Transitions                 json.RawMessage            `json:"transitions"`
	SplitDiagnostics            json.RawMessage            `json:"split_diagnostics"`
	AlignmentDiagnostics        json.RawMessage            `json:"alignment_diagnostics"`
}

type experimentEvent struct {
	RunID        string `json:"run_id"`
	ExperimentID string `json:"experiment_id"`
	Status       string `json:"status"`
	Event        string `json:"event"`
	StartedAt    string `json:"started_at"`
	EndedAt      string `json:"ended_at,omitempty"`
	ExitCode     *int   `json:"exit_code,omitempty"`
}

var (
	experimentRunIDPattern = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	experimentIDPattern    = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,79}$`)
)

type corsPolicy struct {
	origins []string
}

func (p corsPolicy) allows(origin string) (bool, bool) {
	for _, allowed := range p.origins {
		if allowed == "*" {
			return true, true
		}
		if origin == allowed {
			return true, false
		}
	}
	return false, false
}

type rateWindow struct {
	started time.Time
	count   int
}

type apiRateLimiter struct {
	limit   int
	window  time.Duration
	mu      sync.Mutex
	clients map[string]rateWindow
}

func newAPIRateLimiter(limit int) *apiRateLimiter {
	return &apiRateLimiter{limit: limit, window: time.Minute, clients: make(map[string]rateWindow)}
}

func (l *apiRateLimiter) allow(client string, now time.Time) (bool, int, time.Time) {
	if l.limit <= 0 {
		return true, 0, time.Time{}
	}
	if client == "" {
		client = "unknown"
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, exists := l.clients[client]; !exists && len(l.clients) >= 10000 {
		for key, value := range l.clients {
			if now.Sub(value.started) >= 2*l.window {
				delete(l.clients, key)
			}
		}
		if len(l.clients) >= 10000 {
			client = "__overflow__"
		}
	}
	state, exists := l.clients[client]
	if !exists || now.Sub(state.started) >= l.window {
		state = rateWindow{started: now}
	}
	state.count++
	l.clients[client] = state
	remaining := max(0, l.limit-state.count)
	return state.count <= l.limit, remaining, state.started.Add(l.window)
}

func configuredCORS() (corsPolicy, error) {
	var policy corsPolicy
	for _, value := range strings.Split(os.Getenv("ATLAS_API_CORS_ORIGINS"), ",") {
		origin := strings.TrimSpace(value)
		if origin == "" {
			continue
		}
		if origin != "*" {
			parsed, err := url.Parse(origin)
			if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
				return corsPolicy{}, fmt.Errorf("invalid origin %q in ATLAS_API_CORS_ORIGINS", origin)
			}
		}
		policy.origins = append(policy.origins, origin)
	}
	return policy, nil
}

func configuredRateLimit() (int, error) {
	value := strings.TrimSpace(os.Getenv("ATLAS_API_RATE_LIMIT_PER_MINUTE"))
	if value == "" {
		return 120, nil
	}
	limit, err := strconv.Atoi(value)
	if err != nil || limit < 0 || limit > 1_000_000 {
		return 0, errors.New("ATLAS_API_RATE_LIMIT_PER_MINUTE must be an integer from 0 to 1000000")
	}
	return limit, nil
}

func configuredRequestTimeout() (time.Duration, error) {
	value := strings.TrimSpace(os.Getenv("ATLAS_API_REQUEST_TIMEOUT"))
	if value == "" {
		return 30 * time.Second, nil
	}
	timeout, err := time.ParseDuration(value)
	if err != nil || timeout < time.Millisecond || timeout > 5*time.Minute {
		return 0, errors.New("ATLAS_API_REQUEST_TIMEOUT must be a duration from 1ms to 5m")
	}
	return timeout, nil
}

type timeoutResponseWriter struct{ http.ResponseWriter }

func (w timeoutResponseWriter) WriteHeader(status int) {
	if status == http.StatusServiceUnavailable {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
	}
	w.ResponseWriter.WriteHeader(status)
}

func requestTimeout(next http.Handler, timeout time.Duration) http.Handler {
	if timeout <= 0 {
		return next
	}
	handler := http.TimeoutHandler(next, timeout, "{\"error\":\"request timed out\"}\n")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.ServeHTTP(timeoutResponseWriter{ResponseWriter: w}, r)
	})
}

func apiMiddleware(next http.Handler, cors corsPolicy, limiter *apiRateLimiter) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.URL.RequestURI()) > 2048 {
			errorJSON(w, http.StatusRequestURITooLong, "request target exceeds the 2048-byte API limit")
			return
		}
		origin := r.Header.Get("Origin")
		allowed, wildcard := cors.allows(origin)
		if len(cors.origins) > 0 {
			w.Header().Add("Vary", "Origin")
		}
		if origin != "" && allowed {
			if wildcard {
				w.Header().Set("Access-Control-Allow-Origin", "*")
			} else {
				w.Header().Set("Access-Control-Allow-Origin", origin)
			}
			w.Header().Set("Access-Control-Expose-Headers", "RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After")
		}
		if r.Method == http.MethodOptions {
			if origin != "" && !allowed {
				errorJSON(w, http.StatusForbidden, "origin is not allowed by API CORS configuration")
				return
			}
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Accept, Content-Type")
			w.Header().Set("Access-Control-Max-Age", "600")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if origin != "" && len(cors.origins) > 0 && !allowed {
			errorJSON(w, http.StatusForbidden, "origin is not allowed by API CORS configuration")
			return
		}
		client, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			client = r.RemoteAddr
		}
		ok, remaining, reset := limiter.allow(client, time.Now())
		if limiter.limit > 0 {
			w.Header().Set("RateLimit-Limit", strconv.Itoa(limiter.limit))
			w.Header().Set("RateLimit-Remaining", strconv.Itoa(remaining))
			seconds := max(0, int(math.Ceil(time.Until(reset).Seconds())))
			w.Header().Set("RateLimit-Reset", strconv.Itoa(seconds))
		}
		if !ok {
			seconds := max(1, int(math.Ceil(time.Until(reset).Seconds())))
			w.Header().Set("Retry-After", strconv.Itoa(seconds))
			errorJSON(w, http.StatusTooManyRequests, "request rate limit exceeded")
			return
		}
		next.ServeHTTP(w, r)
	})
}

type responseCapture struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func newResponseCapture() *responseCapture {
	return &responseCapture{header: make(http.Header)}
}

func (w *responseCapture) Header() http.Header { return w.header }

func (w *responseCapture) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
}

func (w *responseCapture) Write(body []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.body.Write(body)
}

func matchesETag(header, etag string) bool {
	for _, candidate := range strings.Split(header, ",") {
		candidate = strings.TrimSpace(candidate)
		if candidate == "*" || strings.TrimPrefix(candidate, "W/") == etag {
			return true
		}
	}
	return false
}

func copyHeaders(destination, source http.Header) {
	for key, values := range source {
		destination[key] = append([]string(nil), values...)
	}
}

func cacheResponses(app *App, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capture := newResponseCapture()
		next.ServeHTTP(capture, r)
		status := capture.status
		if status == 0 {
			status = http.StatusOK
		}
		body := capture.body.Bytes()
		cacheable := r.Method == http.MethodGet && r.URL.Path != "/healthz" && r.URL.Path != "/api/v1/health" && status == http.StatusOK &&
			strings.HasPrefix(capture.header.Get("Content-Type"), "application/json") && len(body) <= 2*1024*1024
		if cacheable {
			fingerprint := ""
			if corpus, err := app.loadCorpus(); err == nil {
				fingerprint = corpus.Dataset.DatasetFingerprint
			}
			digest := sha256.Sum256(body)
			etag := fmt.Sprintf(`"%s-%x"`, fingerprint, digest)
			capture.header.Set("ETag", etag)
			capture.header.Set("Cache-Control", "public, max-age=60, stale-while-revalidate=300")
			copyHeaders(w.Header(), capture.header)
			if matchesETag(r.Header.Get("If-None-Match"), etag) {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.WriteHeader(status)
			if _, err := w.Write(body); err != nil {
				log.Printf("write cached response: %v", err)
			}
			return
		}
		copyHeaders(w.Header(), capture.header)
		w.WriteHeader(status)
		if len(body) > 0 {
			if _, err := w.Write(body); err != nil {
				log.Printf("write response: %v", err)
			}
		}
	})
}

func defaultDataDir() string {
	if configured := os.Getenv("LEXICON_DATA_DIR"); configured != "" {
		return configured
	}
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		return filepath.Join("data")
	}
	return filepath.Join(filepath.Dir(file), "..", "..", "data")
}

func (a *App) loadCorpus() (*Corpus, error) {
	path := filepath.Join(a.dataDir, "processed", "starter.json")
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}

	a.mu.RLock()
	if a.corpus != nil && a.mtime.Equal(info.ModTime()) {
		corpus := a.corpus
		a.mu.RUnlock()
		return corpus, nil
	}
	a.mu.RUnlock()

	a.mu.Lock()
	defer a.mu.Unlock()
	if a.corpus != nil && a.mtime.Equal(info.ModTime()) {
		return a.corpus, nil
	}
	contents, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var corpus Corpus
	if err := json.Unmarshal(contents, &corpus); err != nil {
		return nil, fmt.Errorf("decode starter corpus: %w", err)
	}
	a.corpus, a.mtime = &corpus, info.ModTime()
	return a.corpus, nil
}

func (a *App) loadConcordanceIndex(datasetFingerprint string) (*ConcordanceIndex, error) {
	path := filepath.Join(a.dataDir, "indexes", "concordance.json.gz")
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	a.mu.RLock()
	if a.concordanceIndex != nil && a.indexMtime.Equal(info.ModTime()) && a.concordanceIndex.DatasetFingerprint == datasetFingerprint {
		index := a.concordanceIndex
		a.mu.RUnlock()
		return index, nil
	}
	a.mu.RUnlock()
	compressed, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	reader, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		return nil, fmt.Errorf("open concordance index: %w", err)
	}
	contents, readErr := io.ReadAll(reader)
	closeErr := reader.Close()
	if readErr != nil {
		return nil, fmt.Errorf("read concordance index: %w", readErr)
	}
	if closeErr != nil {
		return nil, fmt.Errorf("close concordance index: %w", closeErr)
	}
	var index ConcordanceIndex
	if err := json.Unmarshal(contents, &index); err != nil {
		return nil, fmt.Errorf("decode concordance index: %w", err)
	}
	if index.SchemaVersion != 1 || len(index.Passages) == 0 || index.Tokens == nil {
		return nil, errors.New("concordance index has an unsupported or empty schema")
	}
	if index.DatasetFingerprint != datasetFingerprint {
		return nil, errors.New("concordance index fingerprint does not match the active starter profile")
	}
	a.mu.Lock()
	a.concordanceIndex, a.indexMtime = &index, info.ModTime()
	a.mu.Unlock()
	return &index, nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("write response: %v", err)
	}
}

func errorJSON(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func (a *App) health(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (a *App) corpusSummary(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"dataset": corpus.Dataset, "periods": corpus.Periods})
}

func (a *App) corpusPeriods(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"dataset": map[string]any{"name": corpus.Dataset.Name, "profile": corpus.Dataset.Profile,
			"dataset_fingerprint":          corpus.Dataset.DatasetFingerprint,
			"frequency_period_width_years": corpus.Dataset.FrequencyPeriodWidthYears,
			"observed_date_range":          corpus.Dataset.ObservedDateRange},
		"granularity": periodGranularity(corpus.Dataset.FrequencyPeriodWidthYears),
		"periods":     corpus.Periods,
	})
}

func readModelManifest(path string, target any) (bool, error) {
	contents, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := json.Unmarshal(contents, target); err != nil {
		return false, err
	}
	return true, nil
}

func artifactFingerprintStatus(fingerprint, currentFingerprint string) string {
	if fingerprint == "" {
		return "version-unverified"
	}
	if currentFingerprint == "" || fingerprint != currentFingerprint {
		return "stale"
	}
	return "complete"
}

func containsPeriod(periods []Period, wanted string) bool {
	for _, period := range periods {
		if period.Period == wanted {
			return true
		}
	}
	return false
}

func periodForYear(year, width int) string {
	if width < 1 {
		width = 100
	}
	start := year / width * width
	switch width {
	case 1:
		return strconv.Itoa(start)
	case 10, 100:
		return fmt.Sprintf("%ds", start)
	default:
		return fmt.Sprintf("%d-%d", start, start+width-1)
	}
}

func periodGranularity(width int) string {
	switch width {
	case 1:
		return "publication year"
	case 10:
		return "publication decade"
	case 25:
		return "25-year publication period"
	case 50:
		return "50-year publication period"
	default:
		return "publication century"
	}
}

func (a *App) models(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	manifestPath := filepath.Join(a.dataDir, "models", "pg19-starter", "training-manifest.json")
	var training trainingManifest
	loaded, err := readModelManifest(manifestPath, &training)
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "training manifest is invalid or unavailable")
		return
	}
	if !loaded {
		errorJSON(w, http.StatusServiceUnavailable, "training manifest is not built; run make train-sample")
		return
	}
	currentFingerprint := corpus.Dataset.DatasetFingerprint
	trainingStatus := artifactFingerprintStatus(training.DatasetFingerprint, currentFingerprint)
	modelNames := []string{"word2vec-skipgram", "word2vec-cbow", "fasttext-skipgram"}
	models := make([]map[string]any, 0, len(modelNames))
	for _, modelName := range modelNames {
		runs := make([]modelTrainingRun, 0)
		trainingSeconds := 0.0
		for _, run := range training.Runs {
			if run.Model == modelName {
				runs = append(runs, run)
				trainingSeconds += run.TrainingSeconds
			}
		}
		sort.Slice(runs, func(i, j int) bool { return runs[i].Period < runs[j].Period })
		alignmentPath := filepath.Join(a.dataDir, "models", "pg19-starter", modelName, "alignment-manifest.json")
		var alignment alignmentManifest
		alignmentLoaded, readErr := readModelManifest(alignmentPath, &alignment)
		if readErr != nil {
			errorJSON(w, http.StatusServiceUnavailable, "alignment manifest is invalid or unavailable")
			return
		}
		alignmentStatus := "not-built"
		var alignmentData any
		if alignmentLoaded {
			alignmentStatus = artifactFingerprintStatus(alignment.DatasetFingerprint, currentFingerprint)
			alignmentData = map[string]any{
				"status": alignmentStatus, "generated_at": alignment.GeneratedAt,
				"reference_period": alignment.ReferencePeriod, "anchor_count": len(alignment.AnchorWords),
				"diagnostics": alignment.Diagnostics, "interpretation": alignment.Interpretation,
			}
		}
		modelStatus := trainingStatus
		if len(runs) == 0 && modelStatus == "complete" {
			modelStatus = "not-built"
		}
		models = append(models, map[string]any{
			"model": modelName, "status": modelStatus, "periods": runs,
			"training_seconds": math.Round(trainingSeconds*100) / 100,
			"alignment":        alignmentDataOrStatus(alignmentData, alignmentStatus),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"dataset": map[string]any{"name": corpus.Dataset.Name, "profile": corpus.Dataset.Profile,
			"dataset_fingerprint": currentFingerprint},
		"training": map[string]any{
			"status": trainingStatus, "generated_at": training.GeneratedAt,
			"dataset_fingerprint": training.DatasetFingerprint, "configuration": training.Configuration,
			"numerical_backend_check": training.NumericalBackendCheck,
			"reproducibility":         training.Reproducibility,
		},
		"models": models,
	})
}

func alignmentDataOrStatus(data any, status string) any {
	if data != nil {
		return data
	}
	return map[string]any{"status": status}
}

func readExperimentHistory(ctx context.Context, path string) ([]experimentEvent, error) {
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return []experimentEvent{}, nil
	}
	if err != nil {
		return nil, errors.New("research run journal is unavailable")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, errors.New("research run journal is unavailable")
	}
	if info.Size() > 64*1024*1024 {
		return nil, errors.New("research run journal exceeds the supported size")
	}
	runsByID := make(map[string]experimentEvent)
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var event experimentEvent
		if err := json.Unmarshal(scanner.Bytes(), &event); err != nil || !experimentRunIDPattern.MatchString(event.RunID) || !experimentIDPattern.MatchString(event.ExperimentID) {
			continue
		}
		if event.Status != "running" && event.Status != "completed" && event.Status != "failed" && event.Status != "interrupted" {
			continue
		}
		if event.Event != "started" && event.Event != "finished" {
			continue
		}
		if _, err := time.Parse(time.RFC3339, event.StartedAt); err != nil {
			continue
		}
		if event.EndedAt != "" {
			if _, err := time.Parse(time.RFC3339, event.EndedAt); err != nil {
				continue
			}
		}
		runsByID[event.RunID] = event
	}
	if err := scanner.Err(); err != nil {
		return nil, errors.New("research run journal could not be read")
	}
	runs := make([]experimentEvent, 0, len(runsByID))
	for _, event := range runsByID {
		runs = append(runs, event)
	}
	sort.Slice(runs, func(i, j int) bool {
		if runs[i].StartedAt == runs[j].StartedAt {
			return runs[i].RunID > runs[j].RunID
		}
		return runs[i].StartedAt > runs[j].StartedAt
	})
	return runs, nil
}

func (a *App) experiments(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	limit, offset, err := parsePagination(r, 20, 50)
	if err != nil {
		errorJSON(w, http.StatusBadRequest, err.Error())
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	path := filepath.Join(a.dataDir, "manifests", "research-runs.jsonl")
	runs, err := readExperimentHistory(r.Context(), path)
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		errorJSON(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	total := len(runs)
	if offset >= total {
		runs = []experimentEvent{}
	} else {
		end := min(offset+limit, total)
		runs = runs[offset:end]
	}
	writeJSON(w, http.StatusOK, map[string]any{"dataset": map[string]any{"name": corpus.Dataset.Name,
		"profile": corpus.Dataset.Profile, "dataset_fingerprint": corpus.Dataset.DatasetFingerprint},
		"runs": runs, "total": total, "limit": limit, "offset": offset})
}

func (a *App) experimentByID(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	id := r.PathValue("id")
	if !experimentRunIDPattern.MatchString(id) {
		errorJSON(w, http.StatusBadRequest, "experiment run id must be a UUID")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	runs, err := readExperimentHistory(r.Context(), filepath.Join(a.dataDir, "manifests", "research-runs.jsonl"))
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		errorJSON(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	for _, run := range runs {
		if run.RunID == id {
			writeJSON(w, http.StatusOK, map[string]any{"dataset": map[string]any{"name": corpus.Dataset.Name,
				"profile": corpus.Dataset.Profile, "dataset_fingerprint": corpus.Dataset.DatasetFingerprint}, "run": run})
			return
		}
	}
	errorJSON(w, http.StatusNotFound, "experiment run was not found in the local research journal")
}

func (a *App) corpusCoverage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	type yearSummary struct {
		Year   int   `json:"year"`
		Books  int   `json:"books"`
		Tokens int64 `json:"tokens"`
	}
	byYear := map[int]*yearSummary{}
	eligibleBooks := 0
	for _, book := range corpus.Dataset.Books {
		if book.Year <= 0 || book.Tokens <= 0 {
			continue
		}
		eligibleBooks++
		if byYear[book.Year] == nil {
			byYear[book.Year] = &yearSummary{Year: book.Year}
		}
		byYear[book.Year].Books++
		byYear[book.Year].Tokens += book.Tokens
	}
	years := make([]yearSummary, 0, len(byYear))
	for _, summary := range byYear {
		years = append(years, *summary)
	}
	sort.Slice(years, func(i, j int) bool { return years[i].Year < years[j].Year })
	var inventory any = map[string]any{"status": "unavailable"}
	if contents, readErr := os.ReadFile(filepath.Join(a.dataDir, "manifests", "pg19-ingestion.json")); readErr == nil {
		var manifest struct {
			Metadata struct {
				SHA256 string `json:"sha256"`
			} `json:"metadata"`
			Summary struct {
				MetadataBooks int `json:"metadata_book_count"`
				LocalFiles    int `json:"file_count"`
				ValidFiles    int `json:"valid_file_count"`
				MissingText   int `json:"metadata_ids_without_local_text_count"`
			} `json:"summary"`
		}
		if json.Unmarshal(contents, &manifest) == nil {
			if manifest.Metadata.SHA256 == corpus.Dataset.MetadataSHA {
				inventory = map[string]any{"status": "current", "metadata_record_count": manifest.Summary.MetadataBooks,
					"local_file_count": manifest.Summary.LocalFiles, "valid_local_file_count": manifest.Summary.ValidFiles,
					"metadata_ids_without_local_text_count": manifest.Summary.MissingText}
			} else {
				inventory = map[string]any{"status": "stale"}
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"dataset": map[string]any{"name": corpus.Dataset.Name, "profile": corpus.Dataset.Profile,
			"metadata_sha256": corpus.Dataset.MetadataSHA, "dataset_fingerprint": corpus.Dataset.DatasetFingerprint},
		"coverage_scope": "selected-starter-sample",
		"sample": map[string]any{"selected_books": len(corpus.Dataset.Books), "eligible_books": eligibleBooks,
			"token_count": corpus.Dataset.TokenCount, "year_distribution": years, "periods": corpus.Periods},
		"source_inventory":       inventory,
		"full_corpus_exclusions": "not-computed; metadata records without local text are not source-corpus exclusions",
	})
}

func parsePagination(r *http.Request, defaultLimit, maximumLimit int) (int, int, error) {
	limit, offset := defaultLimit, 0
	var err error
	if value := r.URL.Query().Get("limit"); value != "" {
		limit, err = strconv.Atoi(value)
		if err != nil || limit < 1 || limit > maximumLimit {
			return 0, 0, fmt.Errorf("limit must be an integer from 1 to %d", maximumLimit)
		}
	}
	if value := r.URL.Query().Get("offset"); value != "" {
		offset, err = strconv.Atoi(value)
		if err != nil || offset < 0 || offset > 10000 {
			return 0, 0, errors.New("offset must be an integer from 0 to 10000")
		}
	}
	return limit, offset, nil
}

func (a *App) books(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	limit, offset, err := parsePagination(r, 50, 100)
	if err != nil {
		errorJSON(w, http.StatusBadRequest, err.Error())
		return
	}
	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	period := r.URL.Query().Get("period")
	split := r.URL.Query().Get("split")
	authorID := r.URL.Query().Get("author_id")
	language := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("language")))
	if len(query) > 100 || len(authorID) > 80 || len(language) > 20 {
		errorJSON(w, http.StatusBadRequest, "query, author_id, or language exceeds its supported length")
		return
	}
	if split != "" && split != "train" && split != "validation" && split != "test" {
		errorJSON(w, http.StatusBadRequest, "split must be train, validation, or test")
		return
	}
	minYear, maxYear := 0, 0
	minTokens, maxTokens := int64(0), int64(0)
	parseBound := func(key string, target *int64) bool {
		value := r.URL.Query().Get(key)
		if value == "" {
			return true
		}
		parsed, parseErr := strconv.ParseInt(value, 10, 64)
		if parseErr != nil || parsed < 0 {
			return false
		}
		*target = parsed
		return true
	}
	var minYearBound, maxYearBound int64
	if !parseBound("min_year", &minYearBound) || !parseBound("max_year", &maxYearBound) ||
		!parseBound("min_tokens", &minTokens) || !parseBound("max_tokens", &maxTokens) ||
		minYearBound > 3000 || maxYearBound > 3000 || minTokens > 10_000_000_000 || maxTokens > 10_000_000_000 {
		errorJSON(w, http.StatusBadRequest, "year and token bounds must be non-negative integers within supported ranges")
		return
	}
	minYear, maxYear = int(minYearBound), int(maxYearBound)
	if (minYear > 0 && maxYear > 0 && minYear > maxYear) || (maxTokens > 0 && minTokens > maxTokens) {
		errorJSON(w, http.StatusBadRequest, "minimum filter values must not exceed maximum values")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	if period != "" {
		valid := false
		for _, observed := range corpus.Periods {
			if observed.Period == period {
				valid = true
				break
			}
		}
		if !valid {
			errorJSON(w, http.StatusBadRequest, "period is not present in this starter profile")
			return
		}
	}
	filtered := make([]SourceBook, 0, len(corpus.Dataset.Books))
	for _, book := range corpus.Dataset.Books {
		if r.Context().Err() != nil {
			return
		}
		bookPeriod := periodForYear(book.Year, corpus.Dataset.FrequencyPeriodWidthYears)
		bookHasAuthor := false
		for _, author := range book.Authors {
			if author.ID == authorID && author.Role == "author" {
				bookHasAuthor = true
				break
			}
		}
		bookHasLanguage := false
		for _, code := range book.Languages {
			if strings.EqualFold(code, language) {
				bookHasLanguage = true
				break
			}
		}
		if period != "" && period != bookPeriod || split != "" && split != book.Split ||
			minYear > 0 && book.Year < minYear || maxYear > 0 && book.Year > maxYear ||
			book.Tokens < minTokens || maxTokens > 0 && book.Tokens > maxTokens ||
			authorID != "" && !bookHasAuthor || language != "" && !bookHasLanguage ||
			query != "" && !strings.Contains(strings.ToLower(book.Title+" "+book.ID+" "+strconv.Itoa(book.Year)+" "+strings.Join(book.Languages, " ")), query) {
			continue
		}
		filtered = append(filtered, book)
	}
	sort.Slice(filtered, func(i, j int) bool {
		if filtered[i].Year == filtered[j].Year {
			return filtered[i].ID < filtered[j].ID
		}
		return filtered[i].Year < filtered[j].Year
	})
	results := make([]SourceBook, 0, min(limit, max(0, len(filtered)-offset)))
	if offset < len(filtered) {
		end := min(offset+limit, len(filtered))
		results = append(results, filtered[offset:end]...)
	}
	writeJSON(w, http.StatusOK, map[string]any{"dataset": map[string]any{"name": corpus.Dataset.Name,
		"profile": corpus.Dataset.Profile, "dataset_fingerprint": corpus.Dataset.DatasetFingerprint},
		"books": results, "total": len(filtered), "limit": limit, "offset": offset})
}

func (a *App) bookByID(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	id := r.PathValue("id")
	if len(id) == 0 || len(id) > 10 || strings.Trim(id, "0123456789") != "" {
		errorJSON(w, http.StatusBadRequest, "book id must contain 1 to 10 digits")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	for _, book := range corpus.Dataset.Books {
		if book.ID == id {
			writeJSON(w, http.StatusOK, map[string]any{"book": book, "dataset": map[string]any{"name": corpus.Dataset.Name,
				"profile": corpus.Dataset.Profile, "dataset_fingerprint": corpus.Dataset.DatasetFingerprint}})
			return
		}
	}
	errorJSON(w, http.StatusNotFound, "book is not part of the selected PG-19 sample")
}

func (a *App) bookPassages(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	id := r.PathValue("id")
	if len(id) == 0 || len(id) > 10 || strings.Trim(id, "0123456789") != "" {
		errorJSON(w, http.StatusBadRequest, "book id must contain 1 to 10 digits")
		return
	}
	limit, offset, err := parsePagination(r, 50, 100)
	if err != nil {
		errorJSON(w, http.StatusBadRequest, err.Error())
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(query) > 80 {
		errorJSON(w, http.StatusBadRequest, "query q must be at most 80 bytes")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	var book *SourceBook
	for index := range corpus.Dataset.Books {
		if corpus.Dataset.Books[index].ID == id {
			book = &corpus.Dataset.Books[index]
			break
		}
	}
	if book == nil {
		errorJSON(w, http.StatusNotFound, "book is not part of the selected PG-19 sample")
		return
	}
	if book.Split != "train" && book.Split != "validation" && book.Split != "test" {
		errorJSON(w, http.StatusServiceUnavailable, "book split in the corpus artifact is invalid")
		return
	}
	path := filepath.Join(a.dataDir, "raw", "pg19", book.Split, book.ID+".txt")
	contents, err := os.ReadFile(path)
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "source text for this sampled book is unavailable")
		return
	}
	var matcher *regexp.Regexp
	if query != "" {
		escaped := regexp.QuoteMeta(strings.ToLower(query))
		escaped = strings.ReplaceAll(escaped, " ", `\s+`)
		matcher, err = regexp.Compile(`(?i)(?:^|[^\pL\pN_'’\-])` + escaped + `(?:$|[^\pL\pN_'’\-])`)
		if err != nil {
			errorJSON(w, http.StatusBadRequest, "invalid query")
			return
		}
	}
	results := make([]Passage, 0, limit+1)
	matched := 0
	forEachAnalysisSentenceSpan(string(contents), func(passage Passage) bool {
		if r.Context().Err() != nil {
			return false
		}
		if matcher != nil && !matcher.MatchString(passage.Text) {
			return true
		}
		if matched >= offset {
			passage.BookID, passage.Title, passage.Year = book.ID, book.Title, book.Year
			passage.PassageID = fmt.Sprintf("pg19:%s:%d-%d", book.ID, passage.OriginalStartByte, passage.OriginalEndByte)
			passage.Text = evidenceExcerpt(passage.Text, query, 360)
			results = append(results, passage)
			if len(results) > limit {
				return false
			}
		}
		matched++
		return true
	})
	if r.Context().Err() != nil {
		return
	}
	hasMore := len(results) > limit
	if hasMore {
		results = results[:limit]
	}
	writeJSON(w, http.StatusOK, map[string]any{"book": book, "query": query, "passages": results,
		"limit": limit, "offset": offset, "has_more": hasMore, "source": "PG-19 starter raw text"})
}

var analysisTokenPattern = regexp.MustCompile(`[\pL]+(?:['’][\pL]+)*(?:-[\pL]+)*`)
var analysisSentencePattern = regexp.MustCompile(`[^.!?]+(?:[.!?]+['"’”)]*|$)`)
var placeholderPattern = regexp.MustCompile(`(?i)<[^>]*(?:offensive|discriminatory|censored|placeholder)[^>]*>`)
var gutenbergStartPattern = regexp.MustCompile(`(?i)\*\*\* start of`)
var gutenbergEndPattern = regexp.MustCompile(`(?i)\*\*\* end of`)
var collocationStopwords = func() map[string]bool {
	words := map[string]bool{}
	for _, word := range strings.Fields("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your shall would could should") {
		words[word] = true
	}
	return words
}()

type collocationCounts struct {
	pairs            int
	contextSentences int
	books            map[string]bool
	evidence         []Passage
}

func forEachAnalysisSentence(text string, visit func(string) bool) bool {
	if marker := gutenbergStartPattern.FindStringIndex(text); marker != nil {
		start := marker[0]
		if newline := strings.IndexByte(text[start:], '\n'); newline >= 0 {
			text = text[start+newline+1:]
		}
	}
	if marker := gutenbergEndPattern.FindStringIndex(text); marker != nil {
		text = text[:marker[0]]
	}
	text = placeholderPattern.ReplaceAllString(text, " ")
	for lineStart := 0; lineStart < len(text); {
		lineEnd := strings.IndexByte(text[lineStart:], '\n')
		if lineEnd < 0 {
			lineEnd = len(text)
		} else {
			lineEnd += lineStart
		}
		line := text[lineStart:lineEnd]
		for _, sentence := range analysisSentencePattern.FindAllString(line, -1) {
			sentence = strings.TrimSpace(sentence)
			if sentence != "" && !visit(sentence) {
				return false
			}
		}
		if lineEnd == len(text) {
			break
		}
		lineStart = lineEnd + 1
	}
	return true
}

func analysisSentenceSpans(source string) []Passage {
	spans := make([]Passage, 0)
	forEachAnalysisSentenceSpan(source, func(passage Passage) bool {
		spans = append(spans, passage)
		return true
	})
	return spans
}

func forEachAnalysisSentenceSpan(source string, visit func(Passage) bool) bool {
	start := 0
	if marker := gutenbergStartPattern.FindStringIndex(source); marker != nil {
		if newline := strings.IndexByte(source[marker[0]:], '\n'); newline >= 0 {
			start = marker[0] + newline + 1
		}
	}
	end := len(source)
	if marker := gutenbergEndPattern.FindStringIndex(source[start:]); marker != nil {
		end = start + marker[0]
	}
	text := source[start:end]
	// Replace placeholders with equal-length ASCII spaces, preserving byte positions.
	text = string(placeholderPattern.ReplaceAllFunc([]byte(text), func(value []byte) []byte {
		return []byte(strings.Repeat(" ", len(value)))
	}))
	for lineStart := 0; lineStart < len(text); {
		lineEnd := strings.IndexByte(text[lineStart:], '\n')
		if lineEnd < 0 {
			lineEnd = len(text)
		} else {
			lineEnd += lineStart
		}
		line := text[lineStart:lineEnd]
		for _, match := range analysisSentencePattern.FindAllStringIndex(line, -1) {
			raw := line[match[0]:match[1]]
			sentence := strings.TrimSpace(raw)
			if sentence == "" {
				continue
			}
			leading := strings.Index(raw, sentence)
			originalStart := start + lineStart + match[0] + leading
			originalEnd := originalStart + len(sentence)
			if !visit(Passage{Text: sentence, OriginalStartByte: originalStart, OriginalEndByte: originalEnd}) {
				return false
			}
		}
		if lineEnd == len(text) {
			break
		}
		lineStart = lineEnd + 1
	}
	return true
}

func sentenceTokens(sentence string) []string {
	matches := analysisTokenPattern.FindAllString(sentence, -1)
	for i := range matches {
		matches[i] = strings.ToLower(matches[i])
	}
	return matches
}

func evidenceExcerpt(sentence, target string, maximum int) string {
	runes := []rune(strings.Join(strings.Fields(sentence), " "))
	if len(runes) <= maximum {
		return string(runes)
	}
	lowerRunes, targetRunes := []rune(strings.ToLower(string(runes))), []rune(strings.ToLower(target))
	center := 0
	for i := 0; i+len(targetRunes) <= len(lowerRunes); i++ {
		match := true
		for j := range targetRunes {
			if lowerRunes[i+j] != targetRunes[j] {
				match = false
				break
			}
		}
		if match {
			center = i + len(targetRunes)/2
			break
		}
	}
	start := max(0, center-maximum/2)
	end := min(len(runes), start+maximum)
	if end == len(runes) {
		start = max(0, end-maximum)
	}
	prefix, suffix := "", ""
	if start > 0 {
		prefix = "…"
	}
	if end < len(runes) {
		suffix = "…"
	}
	return prefix + string(runes[start:end]) + suffix
}

func (a *App) collocations(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	target := strings.ToLower(strings.TrimSpace(r.PathValue("word")))
	if target == "" || len(target) > 80 || analysisTokenPattern.FindString(target) != target {
		errorJSON(w, http.StatusBadRequest, "a single-word target of at most 80 bytes is required")
		return
	}
	window := 4
	if value := r.URL.Query().Get("window"); value != "" {
		parsed, err := strconv.Atoi(value)
		if err != nil || parsed < 1 || parsed > 20 {
			errorJSON(w, http.StatusBadRequest, "window must be an integer from 1 to 20")
			return
		}
		window = parsed
	}
	limit := 12
	if value := r.URL.Query().Get("limit"); value != "" {
		parsed, err := strconv.Atoi(value)
		if err != nil || parsed < 1 || parsed > 50 {
			errorJSON(w, http.StatusBadRequest, "limit must be an integer from 1 to 50")
			return
		}
		limit = parsed
	}
	order := r.URL.Query().Get("sort")
	if order == "" {
		order = "npmi"
	}
	if order != "npmi" && order != "frequency" {
		errorJSON(w, http.StatusBadRequest, "sort must be npmi or frequency")
		return
	}
	indexed, used, indexErr := a.indexedCollocations(r.Context(), target, r.URL.Query().Get("period"), window, limit, order)
	if used {
		if indexErr != nil {
			switch {
			case errors.Is(indexErr, errCollocationPeriod):
				errorJSON(w, http.StatusBadRequest, indexErr.Error())
			case errors.Is(indexErr, errCollocationTarget):
				errorJSON(w, http.StatusNotFound, indexErr.Error())
			default:
				errorJSON(w, http.StatusServiceUnavailable, "collocation index is unavailable")
			}
			return
		}
		writeJSON(w, http.StatusOK, indexed)
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	if _, ok := corpus.Analyses[target]; !ok {
		errorJSON(w, http.StatusNotFound, "no indexed occurrence in the PG-19 starter sample")
		return
	}
	requestedPeriod := r.URL.Query().Get("period")
	if requestedPeriod != "" {
		validPeriod := false
		for _, period := range corpus.Periods {
			if period.Period == requestedPeriod {
				validPeriod = true
				break
			}
		}
		if !validPeriod {
			errorJSON(w, http.StatusBadRequest, "period is not present in this starter profile")
			return
		}
	}
	periods := make([]CollocationPeriod, 0, len(corpus.Periods))
	for _, period := range corpus.Periods {
		if requestedPeriod != "" && requestedPeriod != period.Period {
			continue
		}
		if r.Context().Err() != nil {
			return
		}
		bookCounts := map[string]map[string]*collocationCounts{}
		sentenceCount, targetSentences := 0, 0
		for _, book := range corpus.Dataset.Books {
			if periodForYear(book.Year, corpus.Dataset.FrequencyPeriodWidthYears) != period.Period {
				continue
			}
			if r.Context().Err() != nil {
				return
			}
			path := filepath.Join(a.dataDir, "raw", "pg19", book.Split, book.ID+".txt")
			contents, readErr := os.ReadFile(path)
			if readErr != nil {
				continue
			}
			completed := forEachAnalysisSentence(string(contents), func(sentence string) bool {
				if r.Context().Err() != nil {
					return false
				}
				tokens := sentenceTokens(sentence)
				positions := make([]int, 0, 2)
				unique := make(map[string]bool, len(tokens))
				for i, token := range tokens {
					unique[token] = true
					if token == target {
						positions = append(positions, i)
					}
				}
				sentenceCount++
				if len(positions) == 0 {
					for word := range unique {
						if !collocationStopwords[word] {
							entry := getCollocationCount(bookCounts, word, book.ID)
							entry.contextSentences++
						}
					}
					return true
				}
				targetSentences++
				for word := range unique {
					if !collocationStopwords[word] && word != target {
						getCollocationCount(bookCounts, word, book.ID).contextSentences++
					}
				}
				cooccurring := map[string]bool{}
				for _, position := range positions {
					start, end := max(0, position-window), min(len(tokens), position+window+1)
					for i := start; i < end; i++ {
						word := tokens[i]
						if i != position && word != target && !collocationStopwords[word] {
							cooccurring[word] = true
						}
					}
				}
				for word := range cooccurring {
					entry := getCollocationCount(bookCounts, word, book.ID)
					entry.pairs++
					if len(entry.evidence) < 2 {
						text := strings.Join(strings.Fields(sentence), " ")
						if len(text) > 320 {
							text = text[:317] + "…"
						}
						entry.evidence = append(entry.evidence, Passage{BookID: book.ID, Title: book.Title, Year: book.Year, Text: text})
					}
				}
				return true
			})
			if !completed {
				return
			}
		}
		items := make([]Collocation, 0)
		for word, byBook := range bookCounts {
			var total collocationCounts
			total.books = map[string]bool{}
			for _, value := range byBook {
				total.pairs += value.pairs
				total.contextSentences += value.contextSentences
				if value.pairs > 0 {
					for bookID := range value.books {
						total.books[bookID] = true
					}
					for _, passage := range value.evidence {
						if len(total.evidence) == 2 {
							break
						}
						total.evidence = append(total.evidence, passage)
					}
				}
			}
			if total.pairs < 2 || total.contextSentences == 0 || targetSentences == 0 || sentenceCount == 0 {
				continue
			}
			pmi := math.Log2((float64(total.pairs) * float64(sentenceCount)) / (float64(targetSentences) * float64(total.contextSentences)))
			positivePMI := math.Max(0, pmi)
			probability := float64(total.pairs) / float64(sentenceCount)
			npmi := 0.0
			if probability >= 1 {
				npmi = 1
			} else if probability > 0 {
				npmi = pmi / -math.Log2(probability)
			}
			items = append(items, Collocation{Word: word, CooccurrenceSentences: total.pairs, WordSentences: targetSentences, ContextWordSentences: total.contextSentences, PMI: pmi, PositivePMI: positivePMI, NormalizedPMI: npmi, BooksContaining: len(total.books), Evidence: total.evidence})
		}
		sort.Slice(items, func(i, j int) bool {
			if order != "frequency" && items[i].NormalizedPMI != items[j].NormalizedPMI {
				return items[i].NormalizedPMI > items[j].NormalizedPMI
			}
			if items[i].CooccurrenceSentences != items[j].CooccurrenceSentences {
				return items[i].CooccurrenceSentences > items[j].CooccurrenceSentences
			}
			return items[i].Word < items[j].Word
		})
		if len(items) > limit {
			items = items[:limit]
		}
		periods = append(periods, CollocationPeriod{Period: period.Period, WindowTokens: window, SentenceCount: sentenceCount, WordSentences: targetSentences, Collocations: items})
	}
	if requestedPeriod != "" && len(periods) == 0 {
		errorJSON(w, http.StatusBadRequest, "period is not present in this starter profile")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"word": target, "metric": "sentence-window PMI; normalized PMI uses sentences as the sample space", "minimum_cooccurrence_sentences": 2, "periods": periods, "index": map[string]string{"profile": "starter", "fingerprint": corpus.Dataset.DatasetFingerprint}})
}

func getCollocationCount(counts map[string]map[string]*collocationCounts, word, bookID string) *collocationCounts {
	if counts[word] == nil {
		counts[word] = map[string]*collocationCounts{}
	}
	if counts[word][bookID] == nil {
		counts[word][bookID] = &collocationCounts{books: map[string]bool{bookID: true}}
	}
	return counts[word][bookID]
}

func (a *App) search(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	if query == "" {
		errorJSON(w, http.StatusBadRequest, "query parameter q is required")
		return
	}
	if len(query) > 100 {
		errorJSON(w, http.StatusBadRequest, "query parameter q must be at most 100 bytes")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	matches := make([]string, 0, 25)
	for word := range corpus.Analyses {
		if strings.HasPrefix(word, query) {
			matches = append(matches, word)
		}
	}
	sort.Strings(matches)
	if len(matches) > 25 {
		matches = matches[:25]
	}
	writeJSON(w, http.StatusOK, map[string]any{"query": query, "matches": matches, "count": len(matches)})
}

func (a *App) words(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	limit, offset, err := parsePagination(r, 50, 100)
	if err != nil {
		errorJSON(w, http.StatusBadRequest, err.Error())
		return
	}
	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	if len(query) > 100 {
		errorJSON(w, http.StatusBadRequest, "query q must be at most 100 bytes")
		return
	}
	kind := r.URL.Query().Get("type")
	if kind == "" {
		kind = "all"
	}
	if kind != "all" && kind != "unigram" && kind != "phrase" {
		errorJSON(w, http.StatusBadRequest, "type must be all, unigram, or phrase")
		return
	}
	minCount := int64(1)
	if value := r.URL.Query().Get("min_count"); value != "" {
		minCount, err = strconv.ParseInt(value, 10, 64)
		if err != nil || minCount < 0 || minCount > 10_000_000_000 {
			errorJSON(w, http.StatusBadRequest, "min_count must be an integer from 0 to 10000000000")
			return
		}
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	requestedPeriod := r.URL.Query().Get("period")
	selectedPeriods := corpus.Periods
	if requestedPeriod != "" {
		selectedPeriods = nil
		for _, period := range corpus.Periods {
			if period.Period == requestedPeriod {
				selectedPeriods = append(selectedPeriods, period)
			}
		}
		if len(selectedPeriods) == 0 {
			errorJSON(w, http.StatusBadRequest, "period is not present in this starter profile")
			return
		}
	}
	candidates := make([]wordCatalogCandidate, 0, len(corpus.Analyses))
	for word, analysis := range corpus.Analyses {
		if r.Context().Err() != nil {
			return
		}
		if query != "" && !strings.HasPrefix(word, query) {
			continue
		}
		wordKind := "unigram"
		if strings.Contains(word, " ") {
			wordKind = "phrase"
		}
		if kind != "all" && kind != wordKind {
			continue
		}
		var count int64
		prevalence := 0
		for _, period := range selectedPeriods {
			observed := analysis.Counts[period.Period]
			count += int64(observed.Count)
			prevalence += observed.BooksContaining
		}
		if count < minCount {
			continue
		}
		candidates = append(candidates, wordCatalogCandidate{word: word, kind: wordKind, count: count, prevalence: prevalence})
	}
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].count == candidates[j].count {
			return candidates[i].word < candidates[j].word
		}
		return candidates[i].count > candidates[j].count
	})
	total := len(candidates)
	entries := make([]WordCatalogEntry, 0, min(limit, max(0, total-offset)))
	if offset < total {
		end := min(offset+limit, total)
		for _, candidate := range candidates[offset:end] {
			analysis := corpus.Analyses[candidate.word]
			frequency := make([]FrequencyPoint, 0, len(selectedPeriods))
			for _, period := range selectedPeriods {
				counts := analysis.Counts[period.Period]
				perMillion := 0.0
				if period.Tokens > 0 {
					perMillion = float64(counts.Count) / float64(period.Tokens) * 1_000_000
				}
				frequency = append(frequency, FrequencyPoint{Period: period.Period, Count: counts.Count, Tokens: period.Tokens,
					BooksContaining: counts.BooksContaining, PerMillion: perMillion})
			}
			entries = append(entries, WordCatalogEntry{Word: candidate.word, Type: candidate.kind,
				TotalCount: candidate.count, BookPeriodPrevalence: candidate.prevalence, Frequency: frequency})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"dataset": map[string]any{"name": corpus.Dataset.Name, "profile": corpus.Dataset.Profile,
			"dataset_fingerprint": corpus.Dataset.DatasetFingerprint},
		"query": query, "type": kind, "period": requestedPeriod, "min_count": minCount,
		"total": total, "limit": limit, "offset": offset, "results": entries,
	})
}

func (a *App) vocabulary(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	query := r.URL.Query()
	view := query.Get("view")
	if view == "" {
		view = query.Get("direction")
	}
	if view == "" {
		view = "increasing"
	}
	supportedViews := map[string]bool{"increasing": true, "decreasing": true, "frequent": true, "rare": true, "newly-observed": true, "period-distinctive": true}
	if !supportedViews[view] {
		errorJSON(w, http.StatusBadRequest, "view is not supported")
		return
	}
	parseFilter := func(key string, fallback, minimum, maximum int) (int, bool) {
		value := query.Get(key)
		if value == "" {
			return fallback, true
		}
		parsed, err := strconv.Atoi(value)
		return parsed, err == nil && parsed >= minimum && parsed <= maximum
	}
	limit, limitOK := parseFilter("limit", 30, 1, 100)
	minFrequency, frequencyOK := parseFilter("min_frequency", 5, 1, 1_000_000_000)
	minPrevalence, prevalenceOK := parseFilter("min_prevalence", 1, 1, 500)
	minPeriods, periodsOK := parseFilter("min_periods", 1, 1, 100)
	minLength, lengthOK := parseFilter("min_length", 3, 1, 80)
	if !limitOK || !frequencyOK || !prevalenceOK || !periodsOK || !lengthOK {
		errorJSON(w, http.StatusBadRequest, "limit and vocabulary filters must be within their supported integer ranges")
		return
	}
	includeStopwords := query.Get("include_stopwords") == "true"
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	if len(corpus.DocumentCounts) == 0 || len(corpus.Dataset.Books) == 0 {
		errorJSON(w, http.StatusUnprocessableEntity, "per-book word counts are required for unique-document prevalence")
		return
	}
	for _, counts := range corpus.DocumentCounts {
		if len(counts) != len(corpus.Dataset.Books) {
			errorJSON(w, http.StatusUnprocessableEntity, "per-book word-count vectors are inconsistent with the sampled book catalog")
			return
		}
	}
	from, to := query.Get("from"), query.Get("to")
	start, end := 0, len(corpus.Periods)-1
	if from != "" {
		start = -1
		for i, period := range corpus.Periods {
			if period.Period == from {
				start = i
				break
			}
		}
	}
	if to != "" {
		end = -1
		for i, period := range corpus.Periods {
			if period.Period == to {
				end = i
				break
			}
		}
	}
	if start < 0 || end < start || end >= len(corpus.Periods) {
		errorJSON(w, http.StatusBadRequest, "from and to must select an ordered range of available periods")
		return
	}
	selectedPeriods := corpus.Periods[start : end+1]
	if view == "period-distinctive" && len(selectedPeriods) < 2 {
		errorJSON(w, http.StatusUnprocessableEntity, "period-distinctive ranking requires at least two selected periods")
		return
	}
	periodSet := make(map[string]bool, len(selectedPeriods))
	selectedPeriodNames := make([]string, 0, len(selectedPeriods))
	for _, period := range selectedPeriods {
		periodSet[period.Period] = true
		selectedPeriodNames = append(selectedPeriodNames, period.Period)
	}
	bookIndexes := make([]int, 0, corpus.Dataset.BookCount)
	for i, book := range corpus.Dataset.Books {
		bookPeriod := periodForYear(book.Year, corpus.Dataset.FrequencyPeriodWidthYears)
		if periodSet[bookPeriod] {
			bookIndexes = append(bookIndexes, i)
		}
	}
	results := make([]VocabularyCandidate, 0, len(corpus.Analyses))
	for word, analysis := range corpus.Analyses {
		if strings.Contains(word, " ") || len([]rune(word)) < minLength || (!includeStopwords && collocationStopwords[word]) {
			continue
		}
		frequency := make([]FrequencyPoint, 0, len(selectedPeriods))
		totalCount, bookPrevalence := 0, 0
		for _, period := range selectedPeriods {
			counts := analysis.Counts[period.Period]
			count, prevalence := counts.Count, counts.BooksContaining
			perMillion := float64(0)
			if period.Tokens > 0 {
				perMillion = float64(count) / float64(period.Tokens) * 1_000_000
			}
			frequency = append(frequency, FrequencyPoint{Period: period.Period, Count: count, Tokens: period.Tokens, BooksContaining: prevalence, PerMillion: perMillion})
			totalCount += count
			bookPrevalence += prevalence
		}
		documentCounts, ok := corpus.DocumentCounts[word]
		if !ok {
			continue
		}
		documentPrevalence := 0
		for _, index := range bookIndexes {
			if documentCounts[index] > 0 {
				documentPrevalence++
			}
		}
		supported := make([]FrequencyPoint, 0, len(frequency))
		peak, peakIndex := 0.0, 0
		for i, point := range frequency {
			if point.Count > 0 {
				supported = append(supported, point)
			}
			if point.PerMillion > peak {
				peak, peakIndex = point.PerMillion, i
			}
		}
		if totalCount < minFrequency || documentPrevalence < minPrevalence || len(supported) < minPeriods {
			continue
		}
		first, last := supported[0], supported[len(supported)-1]
		others := 0.0
		if len(frequency) > 1 {
			for i, point := range frequency {
				if i != peakIndex {
					others += point.PerMillion
				}
			}
			others /= float64(len(frequency) - 1)
		}
		if others < 0.5 {
			others = 0.5
		}
		results = append(results, VocabularyCandidate{Word: word, Frequency: frequency, TotalCount: totalCount, BookPeriodPrevalence: bookPrevalence, DocumentPrevalence: documentPrevalence, SupportedPeriods: len(supported), FirstPeriod: first.Period, LastPeriod: last.Period, PeakPeriod: frequency[peakIndex].Period, FirstPerMillion: first.PerMillion, LastPerMillion: last.PerMillion, DeltaPerMillion: last.PerMillion - first.PerMillion, Distinctiveness: peak / others, AuthorPrevalence: authorPrevalenceForPeriods(selectedPeriodNames, corpus.Dataset.FrequencyPeriodWidthYears, corpus.Dataset.Books, documentCounts, true)})
	}
	sort.Slice(results, func(i, j int) bool {
		a, b := results[i], results[j]
		switch view {
		case "increasing":
			if a.DeltaPerMillion != b.DeltaPerMillion {
				return a.DeltaPerMillion > b.DeltaPerMillion
			}
		case "decreasing":
			if a.DeltaPerMillion != b.DeltaPerMillion {
				return a.DeltaPerMillion < b.DeltaPerMillion
			}
		case "frequent":
			if a.TotalCount != b.TotalCount {
				return a.TotalCount > b.TotalCount
			}
		case "rare":
			if a.TotalCount != b.TotalCount {
				return a.TotalCount < b.TotalCount
			}
		case "newly-observed":
			firstA, firstB := periodIndex(corpus.Periods, a.FirstPeriod), periodIndex(corpus.Periods, b.FirstPeriod)
			if firstA != firstB {
				return firstA > firstB
			}
			if a.TotalCount != b.TotalCount {
				return a.TotalCount > b.TotalCount
			}
		case "period-distinctive":
			if a.Distinctiveness != b.Distinctiveness {
				return a.Distinctiveness > b.Distinctiveness
			}
		}
		return a.Word < b.Word
	})
	if len(results) > limit {
		results = results[:limit]
	}
	comparison := "frequency values are occurrences per million eligible period tokens"
	if view == "increasing" || view == "decreasing" {
		comparison = "last represented selected century minus first represented selected century; per million eligible tokens"
	}
	if view == "period-distinctive" {
		comparison = "peak period rate divided by mean rate in the other selected periods; 0.5 per-million pseudocount floor"
	}
	writeJSON(w, http.StatusOK, map[string]any{"dataset": corpus.Dataset, "periods": selectedPeriods, "available_periods": corpus.Periods, "view": view, "comparison": comparison, "selection": "single-token vocabulary from the sampled corpus; first/last observed periods refer only to this corpus sample", "filters": map[string]any{"from": selectedPeriods[0].Period, "to": selectedPeriods[len(selectedPeriods)-1].Period, "min_frequency": minFrequency, "min_prevalence": minPrevalence, "min_periods": minPeriods, "min_length": minLength, "include_stopwords": includeStopwords, "available_book_filters": false, "available_author_filters": false}, "results": results})
}

func periodIndex(periods []Period, name string) int {
	for i, period := range periods {
		if period.Period == name {
			return i
		}
	}
	return -1
}

func (a *App) concordance(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query == "" || len(query) > 80 {
		errorJSON(w, http.StatusBadRequest, "query q is required and must be at most 80 characters")
		return
	}
	mode := r.URL.Query().Get("mode")
	if mode == "" {
		mode = "word"
		if strings.ContainsAny(query, " \t\r\n") {
			mode = "phrase"
		}
	}
	if mode != "word" && mode != "phrase" && mode != "prefix" {
		errorJSON(w, http.StatusBadRequest, "mode must be word, phrase, or prefix")
		return
	}
	if mode != "phrase" && strings.ContainsAny(query, " \t\r\n") {
		errorJSON(w, http.StatusBadRequest, "word and prefix modes accept one token; use phrase mode for multiple words")
		return
	}
	caseSensitive := false
	if value := r.URL.Query().Get("case_sensitive"); value != "" {
		parsed, parseErr := strconv.ParseBool(value)
		if parseErr != nil {
			errorJSON(w, http.StatusBadRequest, "case_sensitive must be true or false")
			return
		}
		caseSensitive = parsed
	}
	contextWidth := 80
	if value := r.URL.Query().Get("context"); value != "" {
		parsed, parseErr := strconv.Atoi(value)
		if parseErr != nil || parsed < 20 || parsed > 160 {
			errorJSON(w, http.StatusBadRequest, "context must be an integer from 20 to 160 characters")
			return
		}
		contextWidth = parsed
	}
	limit, offset := 50, 0
	var err error
	if value := r.URL.Query().Get("limit"); value != "" {
		limit, err = strconv.Atoi(value)
		if err != nil || limit < 1 || limit > 100 {
			errorJSON(w, http.StatusBadRequest, "limit must be an integer from 1 to 100")
			return
		}
	}
	if value := r.URL.Query().Get("offset"); value != "" {
		offset, err = strconv.Atoi(value)
		if err != nil || offset < 0 || offset > 10000 {
			errorJSON(w, http.StatusBadRequest, "offset must be an integer from 0 to 10000")
			return
		}
	}
	wantedPeriod := r.URL.Query().Get("period")
	parseYear := func(key string) (int, bool) {
		value := r.URL.Query().Get(key)
		if value == "" {
			return 0, true
		}
		year, parseErr := strconv.Atoi(value)
		return year, parseErr == nil && year >= 1000 && year <= 3000
	}
	yearFrom, fromOK := parseYear("year_from")
	yearTo, toOK := parseYear("year_to")
	if !fromOK || !toOK || (yearFrom > 0 && yearTo > 0 && yearFrom > yearTo) {
		errorJSON(w, http.StatusBadRequest, "year_from and year_to must be ordered years between 1000 and 3000")
		return
	}
	bookID := r.URL.Query().Get("book_id")
	escapedParts := make([]string, 0, len(strings.Fields(query)))
	for _, part := range strings.Fields(query) {
		escapedParts = append(escapedParts, regexp.QuoteMeta(part))
	}
	escaped := strings.Join(escapedParts, "\\s+")
	if mode == "prefix" {
		escaped += "[\\pL\\pN_'’\\-]*"
	}
	regexPrefix := ""
	if !caseSensitive {
		regexPrefix = "(?i)"
	}
	matcher, err := regexp.Compile(regexPrefix + "(?:^|[^\\pL\\pN_'’\\-])" + escaped + "(?:$|[^\\pL\\pN_'’\\-])")
	if err != nil {
		errorJSON(w, http.StatusBadRequest, "invalid query")
		return
	}
	datasetProfile := r.URL.Query().Get("profile")
	if datasetProfile == "" {
		datasetProfile = "starter"
	}
	if datasetProfile == "full-corpus" {
		a.concordanceFull(w, r, query, mode, caseSensitive, contextWidth, limit, offset,
			wantedPeriod, yearFrom, yearTo, bookID, matcher)
		return
	}
	if datasetProfile != "starter" {
		errorJSON(w, http.StatusBadRequest, "profile must be starter or full-corpus")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	validPeriod := wantedPeriod == ""
	for _, period := range corpus.Periods {
		if period.Period == wantedPeriod {
			validPeriod = true
			break
		}
	}
	if !validPeriod {
		errorJSON(w, http.StatusBadRequest, "period is not present in this starter profile")
		return
	}
	index, err := a.loadConcordanceIndex(corpus.Dataset.DatasetFingerprint)
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "concordance index is unavailable or does not match the starter profile; rebuild it with make data-sample")
		return
	}
	books := make(map[string]SourceBook, len(corpus.Dataset.Books))
	for _, book := range corpus.Dataset.Books {
		books[book.ID] = book
	}
	if bookID != "" {
		if _, found := books[bookID]; !found {
			errorJSON(w, http.StatusBadRequest, "book_id is not present in this starter profile")
			return
		}
	}
	candidateIndexes := concordanceCandidateIndexes(*index, query, mode)
	results := make([]Passage, 0, limit+1)
	matched := 0
	for _, candidateIndex := range candidateIndexes {
		if candidateIndex < 0 || candidateIndex >= len(index.Passages) {
			continue
		}
		passage := index.Passages[candidateIndex]
		book, found := books[passage.BookID]
		if !found || (wantedPeriod != "" && periodForYear(book.Year, corpus.Dataset.FrequencyPeriodWidthYears) != wantedPeriod) || (bookID != "" && book.ID != bookID) || (yearFrom > 0 && book.Year < yearFrom) || (yearTo > 0 && book.Year > yearTo) {
			continue
		}
		if r.Context().Err() != nil {
			return
		}
		if !matcher.MatchString(passage.Text) {
			continue
		}
		if matched >= offset {
			passage.Title = book.Title
			passage.Year = book.Year
			passage.ContextLeft, passage.MatchText, passage.ContextRight = concordanceKWIC(passage.Text, matcher, contextWidth)
			passage.Text = strings.TrimSpace(strings.Join([]string{passage.ContextLeft, passage.MatchText, passage.ContextRight}, " "))
			passage.PassageID = fmt.Sprintf("pg19:%s:%d-%d", book.ID, passage.OriginalStartByte, passage.OriginalEndByte)
			results = append(results, passage)
			if len(results) > limit {
				break
			}
		}
		matched++
	}
	hasMore := len(results) > limit
	if hasMore {
		results = results[:limit]
	}
	writeJSON(w, http.StatusOK, map[string]any{"query": query, "mode": mode, "case_sensitive": caseSensitive, "context": contextWidth, "period": wantedPeriod, "year_from": yearFrom, "year_to": yearTo, "book_id": bookID, "limit": limit, "offset": offset, "results": results, "has_more": hasMore, "source": "PG-19 starter concordance index", "dataset": map[string]any{"name": corpus.Dataset.Name, "profile": corpus.Dataset.Profile, "source": corpus.Dataset.Source, "generated_at": corpus.Dataset.GeneratedAt, "dataset_fingerprint": corpus.Dataset.DatasetFingerprint, "sample_rule": corpus.Dataset.SampleRule, "date_note": corpus.Dataset.DateNote}})
}

func concordanceCandidateIndexes(index ConcordanceIndex, query, mode string) []int {
	terms := sentenceTokens(query)
	if len(terms) == 0 {
		return nil
	}
	if mode == "prefix" {
		prefix := terms[0]
		candidates := make(map[int]struct{})
		for token, indexes := range index.Tokens {
			if strings.HasPrefix(token, prefix) {
				for _, candidate := range indexes {
					candidates[candidate] = struct{}{}
				}
			}
		}
		result := make([]int, 0, len(candidates))
		for candidate := range candidates {
			result = append(result, candidate)
		}
		sort.Ints(result)
		return result
	}
	candidates := append([]int(nil), index.Tokens[terms[0]]...)
	for _, term := range terms[1:] {
		next := index.Tokens[term]
		intersected := make([]int, 0, min(len(candidates), len(next)))
		left, right := 0, 0
		for left < len(candidates) && right < len(next) {
			switch {
			case candidates[left] == next[right]:
				intersected = append(intersected, candidates[left])
				left++
				right++
			case candidates[left] < next[right]:
				left++
			default:
				right++
			}
		}
		candidates = intersected
		if len(candidates) == 0 {
			break
		}
	}
	return candidates
}

func concordanceKWIC(sentence string, matcher *regexp.Regexp, width int) (string, string, string) {
	indices := matcher.FindStringIndex(sentence)
	if indices == nil {
		return "", sentence, ""
	}
	matchStartByte := indices[0]
	if matchStartByte > 0 {
		matchStartByte += len(string([]rune(sentence[matchStartByte:])[0]))
	}
	runes := []rune(sentence)
	byteToRune := func(offset int) int { return len([]rune(sentence[:offset])) }
	startMatch, endMatch := byteToRune(matchStartByte), byteToRune(indices[1])
	if indices[1] < len(sentence) && endMatch > startMatch {
		endMatch-- // The regexp consumes one trailing token boundary; it is context, not part of the match.
	}
	start, end := max(0, startMatch-width), min(len(runes), endMatch+width)
	for start > 0 && !strings.ContainsRune(" \t\n\r", runes[start-1]) {
		start--
	}
	for end < len(runes) && !strings.ContainsRune(" \t\n\r", runes[end]) {
		end++
	}
	left, match, right := strings.TrimSpace(string(runes[start:startMatch])), string(runes[startMatch:endMatch]), strings.TrimSpace(string(runes[endMatch:end]))
	if start > 0 {
		left = "…" + left
	}
	if end < len(runes) {
		right += "…"
	}
	return strings.Join(strings.Fields(left), " "), match, strings.Join(strings.Fields(right), " ")
}

func (a *App) suggestions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	common := map[string]bool{}
	for _, word := range strings.Fields("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your said shall well would then upon") {
		common[word] = true
	}
	type suggestion struct {
		Word  string `json:"word"`
		Count int    `json:"count"`
	}
	items := make([]suggestion, 0, len(corpus.Analyses))
	for word, analysis := range corpus.Analyses {
		if common[word] || len(word) < 4 || strings.Contains(word, " ") || len(analysis.Passages) == 0 {
			continue
		}
		count := 0
		for _, period := range analysis.Counts {
			count += period.Count
		}
		items = append(items, suggestion{Word: word, Count: count})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].Count == items[j].Count {
			return items[i].Word < items[j].Word
		}
		return items[i].Count > items[j].Count
	})
	if len(items) > 6 {
		items = items[:6]
	}
	writeJSON(w, http.StatusOK, map[string]any{"suggestions": items})
}

func phrasePassages(ctx context.Context, phrase string, books []SourceBook, dataDir string) []Passage {
	escaped := regexp.QuoteMeta(phrase)
	escaped = strings.ReplaceAll(escaped, "\\ ", `\s+`)
	matcher := regexp.MustCompile(`(?i)(?:^|[^\pL\pN_])` + escaped + `(?:$|[^\pL\pN_])`)
	passages := make([]Passage, 0, 4)
	for _, book := range books {
		if ctx.Err() != nil {
			return passages
		}
		if len(passages) == 4 {
			break
		}
		path := filepath.Join(dataDir, "raw", "pg19", book.Split, book.ID+".txt")
		contents, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		forEachAnalysisSentenceSpan(string(contents), func(passage Passage) bool {
			if ctx.Err() != nil {
				return false
			}
			if len(passage.Text) < 35 || !matcher.MatchString(passage.Text) {
				return true
			}
			passage.BookID = book.ID
			passage.Title = book.Title
			passage.Year = book.Year
			passage.PassageID = fmt.Sprintf("pg19:%s:%d-%d", book.ID, passage.OriginalStartByte, passage.OriginalEndByte)
			passages = append(passages, passage)
			return false
		})
		if ctx.Err() != nil {
			return passages
		}
		if len(passages) == 4 || (len(passages) > 0 && passages[len(passages)-1].BookID == book.ID) {
			break
		}
	}
	return passages
}

func documentFrequencyStatistics(word, period string, periodWidthYears int, books []SourceBook, documentCounts []int) FrequencyStatistics {
	if len(documentCounts) == 0 {
		return FrequencyStatistics{UncertaintyStatus: "unavailable: document-level count artifact is missing"}
	}
	type observation struct {
		count  int
		tokens int64
	}
	observations := make([]observation, 0, 5)
	bookRates := make([]float64, 0, 5)
	for index, book := range books {
		if periodForYear(book.Year, periodWidthYears) != period || book.Tokens <= 0 {
			continue
		}
		count := 0
		if index < len(documentCounts) {
			count = documentCounts[index]
		}
		observations = append(observations, observation{count: count, tokens: book.Tokens})
		bookRates = append(bookRates, float64(count)/float64(book.Tokens)*1_000_000)
	}
	if len(observations) == 0 {
		return FrequencyStatistics{UncertaintyStatus: "unavailable: no sampled books in period"}
	}
	balanced := 0.0
	for _, rate := range bookRates {
		balanced += rate
	}
	balanced /= float64(len(bookRates))
	statistics := FrequencyStatistics{BooksSampled: len(observations), BookBalancedPerMillion: &balanced}
	if len(observations) < 5 {
		statistics.UncertaintyStatus = fmt.Sprintf("withheld: document bootstrap requires at least 5 books; n=%d", len(observations))
		return statistics
	}
	seed := sha256.Sum256([]byte("lexicon-atlas-document-bootstrap-v1:" + period + ":" + word))
	state := binary.BigEndian.Uint32(seed[:4])
	if state == 0 {
		state = 0x6D2B79F5
	}
	bootstrapRates := make([]float64, 0, 2000)
	for replicate := 0; replicate < 2000; replicate++ {
		var count int64
		var tokens int64
		for draw := 0; draw < len(observations); draw++ {
			state ^= state << 13
			state ^= state >> 17
			state ^= state << 5
			sample := observations[int(state%uint32(len(observations)))]
			count += int64(sample.count)
			tokens += sample.tokens
		}
		if tokens > 0 {
			bootstrapRates = append(bootstrapRates, float64(count)/float64(tokens)*1_000_000)
		}
	}
	sort.Float64s(bootstrapRates)
	quantile := func(probability float64) float64 {
		position := probability * float64(len(bootstrapRates)-1)
		lower := int(math.Floor(position))
		upper := min(lower+1, len(bootstrapRates)-1)
		weight := position - float64(lower)
		return bootstrapRates[lower]*(1-weight) + bootstrapRates[upper]*weight
	}
	low, high := quantile(0.025), quantile(0.975)
	statistics.Bootstrap95Low, statistics.Bootstrap95High = &low, &high
	statistics.UncertaintyStatus = "document bootstrap percentile interval (2,000 replicates; deterministic word-period seed)"
	return statistics
}

func wordFrequencyPoints(value string, corpus *Corpus) ([]FrequencyPoint, bool) {
	raw, ok := corpus.Analyses[value]
	if !ok {
		return nil, false
	}
	frequency := make([]FrequencyPoint, 0, len(corpus.Periods))
	documentCounts, hasDocumentCounts := corpus.DocumentCounts[value]
	for _, period := range corpus.Periods {
		count := raw.Counts[period.Period]
		perMillion := float64(0)
		if period.Tokens > 0 {
			perMillion = float64(count.Count) / float64(period.Tokens) * 1_000_000
		}
		statistics := documentFrequencyStatistics(value, period.Period, corpus.Dataset.FrequencyPeriodWidthYears, corpus.Dataset.Books, documentCounts)
		authorStats := authorPrevalenceForPeriod(period.Period, corpus.Dataset.FrequencyPeriodWidthYears,
			corpus.Dataset.Books, documentCounts, hasDocumentCounts)
		if !hasDocumentCounts {
			statistics = FrequencyStatistics{UncertaintyStatus: "unavailable: document-level count artifact is missing"}
		}
		frequency = append(frequency, FrequencyPoint{Period: period.Period, Count: count.Count, Tokens: period.Tokens, BooksContaining: count.BooksContaining, PerMillion: perMillion,
			AuthorsSampled: authorStats.Sampled, AuthorsContaining: authorStats.Containing,
			AuthorPrevalence: authorStats.Prevalence, AuthorPrevalenceStatus: authorStats.Status,
			BooksSampled: statistics.BooksSampled, BookBalancedPerMillion: statistics.BookBalancedPerMillion,
			Bootstrap95Low: statistics.Bootstrap95Low, Bootstrap95High: statistics.Bootstrap95High,
			UncertaintyStatus: statistics.UncertaintyStatus})
	}
	return frequency, true
}

type authorPrevalenceStatistics struct {
	Sampled    int      `json:"authors_sampled"`
	Containing int      `json:"authors_containing"`
	Prevalence *float64 `json:"proportion"`
	Status     string   `json:"status"`
}

func authorPrevalenceForPeriod(period string, width int, books []SourceBook, documentCounts []int, hasDocumentCounts bool) authorPrevalenceStatistics {
	return authorPrevalenceForPeriods([]string{period}, width, books, documentCounts, hasDocumentCounts)
}

func authorPrevalenceForPeriods(periods []string, width int, books []SourceBook, documentCounts []int, hasDocumentCounts bool) authorPrevalenceStatistics {
	if !hasDocumentCounts || len(documentCounts) != len(books) {
		return authorPrevalenceStatistics{Status: "unavailable: per-book term counts are missing or inconsistent"}
	}
	selectedPeriods := make(map[string]bool, len(periods))
	for _, period := range periods {
		selectedPeriods[period] = true
	}
	authors := make(map[string]bool)
	for index, book := range books {
		if !selectedPeriods[periodForYear(book.Year, width)] {
			continue
		}
		for _, author := range book.Authors {
			if author.Role != "author" || author.ID == "" {
				continue
			}
			if documentCounts[index] > 0 {
				authors[author.ID] = true
			} else if _, exists := authors[author.ID]; !exists {
				authors[author.ID] = false
			}
		}
	}
	if len(authors) == 0 {
		return authorPrevalenceStatistics{Status: "unavailable: no cataloged authors in this period"}
	}
	containing := 0
	for _, observed := range authors {
		if observed {
			containing++
		}
	}
	prevalence := float64(containing) / float64(len(authors))
	return authorPrevalenceStatistics{Sampled: len(authors), Containing: containing, Prevalence: &prevalence,
		Status: "available: distinct cataloged authors with at least one sampled book; coauthored books count for each listed author"}
}

func (a *App) wordFrequency(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	value := strings.ToLower(strings.TrimSpace(r.PathValue("word")))
	if value == "" || len(value) > 100 {
		errorJSON(w, http.StatusBadRequest, "word path segment is required and must be at most 100 bytes")
		return
	}
	profile := r.URL.Query().Get("profile")
	if profile == "partial-corpus" {
		a.partialWordFrequency(w, r, value, r.URL.Query().Get("period"))
		return
	}
	if profile != "" && profile != "starter" {
		errorJSON(w, http.StatusBadRequest, "profile must be starter or partial-corpus")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	frequency, ok := wordFrequencyPoints(value, corpus)
	if !ok {
		errorJSON(w, http.StatusNotFound, "no indexed occurrence in the PG-19 starter sample")
		return
	}
	period := r.URL.Query().Get("period")
	if period != "" {
		if !containsPeriod(corpus.Periods, period) {
			errorJSON(w, http.StatusBadRequest, "period is not present in this starter profile")
			return
		}
		filtered := make([]FrequencyPoint, 0, 1)
		for _, point := range frequency {
			if point.Period == period {
				filtered = append(filtered, point)
				break
			}
		}
		frequency = filtered
	}
	writeJSON(w, http.StatusOK, map[string]any{"word": value, "period": period, "frequency": frequency,
		"dataset": map[string]any{"name": corpus.Dataset.Name, "profile": corpus.Dataset.Profile,
			"dataset_fingerprint": corpus.Dataset.DatasetFingerprint}})
}

func (a *App) compare(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		errorJSON(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	var input compareRequest
	if err := decoder.Decode(&input); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			errorJSON(w, http.StatusRequestEntityTooLarge, "comparison request body must be at most 4096 bytes")
			return
		}
		errorJSON(w, http.StatusBadRequest, "comparison request must be valid JSON with only words and periods fields")
		return
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		errorJSON(w, http.StatusBadRequest, "comparison request must contain one JSON object")
		return
	}
	if len(input.Words) < 2 || len(input.Words) > 4 {
		errorJSON(w, http.StatusBadRequest, "comparison requires between 2 and 4 words")
		return
	}
	words := make([]string, 0, len(input.Words))
	seenWords := make(map[string]bool, len(input.Words))
	for _, item := range input.Words {
		word := strings.ToLower(strings.TrimSpace(item))
		if word == "" || len(word) > 100 {
			errorJSON(w, http.StatusBadRequest, "each word must contain 1 to 100 bytes")
			return
		}
		if seenWords[word] {
			errorJSON(w, http.StatusBadRequest, "comparison words must be unique")
			return
		}
		seenWords[word] = true
		words = append(words, word)
	}
	if len(input.Periods) > 6 {
		errorJSON(w, http.StatusBadRequest, "at most 6 periods may be selected")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	selectedSet := make(map[string]bool, len(input.Periods))
	for _, period := range input.Periods {
		if !containsPeriod(corpus.Periods, period) || selectedSet[period] {
			errorJSON(w, http.StatusBadRequest, "periods must be distinct periods present in this starter profile")
			return
		}
		selectedSet[period] = true
	}
	selectedPeriods := make([]Period, 0, len(corpus.Periods))
	for _, period := range corpus.Periods {
		if len(selectedSet) == 0 || selectedSet[period.Period] {
			selectedPeriods = append(selectedPeriods, period)
		}
	}
	series := make([]compareSeries, 0, len(words))
	for _, word := range words {
		frequency, ok := wordFrequencyPoints(word, corpus)
		if !ok {
			errorJSON(w, http.StatusNotFound, "a requested word is not indexed in the PG-19 starter sample")
			return
		}
		frequencyByPeriod := make(map[string]FrequencyPoint, len(frequency))
		for _, point := range frequency {
			frequencyByPeriod[point.Period] = point
		}
		selectedFrequency := make([]FrequencyPoint, 0, len(selectedPeriods))
		for _, period := range selectedPeriods {
			selectedFrequency = append(selectedFrequency, frequencyByPeriod[period.Period])
		}
		series = append(series, compareSeries{Word: word, Frequency: selectedFrequency})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"dataset": map[string]any{"name": corpus.Dataset.Name, "profile": corpus.Dataset.Profile,
			"dataset_fingerprint": corpus.Dataset.DatasetFingerprint},
		"periods": selectedPeriods, "series": series,
		"metric":         "corpus-observed frequency per million eligible tokens, with book-level support and available document-bootstrap bounds",
		"interpretation": "Frequency differences describe this selected literary sample and do not establish semantic change.",
	})
}

func (a *App) word(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	value := strings.ToLower(strings.TrimSpace(r.PathValue("word")))
	if value == "" || len(value) > 100 {
		errorJSON(w, http.StatusBadRequest, "word path segment is required and must be at most 100 bytes")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py")
		return
	}
	raw, ok := corpus.Analyses[value]
	if !ok {
		errorJSON(w, http.StatusNotFound, "no indexed occurrence in the PG-19 starter sample")
		return
	}
	frequency, _ := wordFrequencyPoints(value, corpus)
	passages := raw.Passages
	if strings.Contains(value, " ") {
		passages = phrasePassages(r.Context(), value, corpus.Dataset.Books, a.dataDir)
		if r.Context().Err() != nil {
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"word": value, "frequency": frequency, "passages": passages, "dataset": corpus.Dataset, "profile": corpus.Dataset.Profile})
}

func (a *App) loadSemanticLookup(word string) (*semanticLookup, int, string) {
	corpus, err := a.loadCorpus()
	if err != nil {
		return nil, http.StatusServiceUnavailable, "PG-19 starter artifact is not built; run python3 scripts/build_starter.py"
	}
	trainingPath := filepath.Join(a.dataDir, "models", "pg19-starter", "training-manifest.json")
	var training trainingManifest
	loaded, err := readModelManifest(trainingPath, &training)
	if err != nil || !loaded || training.NumericalBackendCheck["negative_one_dot_product"] != "passed" {
		return nil, http.StatusServiceUnavailable, "embedding models have not passed the Gensim numerical backend check; run make train-sample and rebuild semantic artifacts"
	}
	trainingStatus := artifactFingerprintStatus(training.DatasetFingerprint, corpus.Dataset.DatasetFingerprint)
	if trainingStatus == "stale" {
		return nil, http.StatusServiceUnavailable, "training manifest does not match the active PG-19 starter"
	}
	path := filepath.Join(a.dataDir, "processed", "semantic-atlas.json")
	contents, err := os.ReadFile(path)
	if err != nil {
		return nil, http.StatusServiceUnavailable, "semantic atlas artifact is not built"
	}
	var atlas semanticAtlasArtifact
	if err := json.Unmarshal(contents, &atlas); err != nil {
		return nil, http.StatusInternalServerError, "semantic atlas artifact could not be decoded"
	}
	atlasStatus := artifactFingerprintStatus(atlas.DatasetFingerprint, corpus.Dataset.DatasetFingerprint)
	if atlasStatus == "stale" {
		return nil, http.StatusServiceUnavailable, "semantic atlas does not match the active PG-19 starter"
	}
	analysis, ok := atlas.Words[word]
	if !ok {
		return nil, http.StatusNotFound, "no aligned trajectory is available for this word"
	}
	compatibility := "complete"
	if trainingStatus == "version-unverified" || atlasStatus == "version-unverified" {
		compatibility = "version-unverified"
	}
	return &semanticLookup{
		Dataset: map[string]string{"name": corpus.Dataset.Name, "profile": corpus.Dataset.Profile,
			"dataset_fingerprint": corpus.Dataset.DatasetFingerprint},
		Periods: corpus.Periods, Model: atlas.Model, ReferencePeriod: atlas.ReferencePeriod,
		GeneratedAt: atlas.GeneratedAt, CompatibilityStatus: compatibility, Analysis: analysis,
	}, http.StatusOK, ""
}

func semanticWordPath(r *http.Request) (string, bool) {
	word := strings.ToLower(strings.TrimSpace(r.PathValue("word")))
	return word, word != "" && len(word) <= 100
}

func (a *App) semanticWord(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	word, valid := semanticWordPath(r)
	if !valid {
		errorJSON(w, http.StatusBadRequest, "word path segment is required and must be at most 100 bytes")
		return
	}
	lookup, status, message := a.loadSemanticLookup(word)
	if status != http.StatusOK {
		errorJSON(w, status, message)
		return
	}
	var result any
	if err := json.Unmarshal(lookup.Analysis, &result); err != nil {
		errorJSON(w, http.StatusInternalServerError, "semantic analysis could not be decoded")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"word": word, "analysis": result,
		"dataset": lookup.Dataset, "model": lookup.Model, "generated_at": lookup.GeneratedAt,
		"compatibility_status": lookup.CompatibilityStatus})
}

func decodeSemanticWordRecord(lookup *semanticLookup) (semanticWordRecord, error) {
	var record semanticWordRecord
	if err := json.Unmarshal(lookup.Analysis, &record); err != nil {
		return semanticWordRecord{}, errors.New("semantic analysis could not be decoded")
	}
	return record, nil
}

func (a *App) semanticNeighbors(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	word, valid := semanticWordPath(r)
	if !valid {
		errorJSON(w, http.StatusBadRequest, "word path segment is required and must be at most 100 bytes")
		return
	}
	limit := 12
	if value := r.URL.Query().Get("limit"); value != "" {
		parsed, err := strconv.Atoi(value)
		if err != nil || parsed < 1 || parsed > 50 {
			errorJSON(w, http.StatusBadRequest, "limit must be an integer from 1 to 50")
			return
		}
		limit = parsed
	}
	period := r.URL.Query().Get("period")
	lookup, status, message := a.loadSemanticLookup(word)
	if status != http.StatusOK {
		errorJSON(w, status, message)
		return
	}
	if period != "" {
		if !containsPeriod(lookup.Periods, period) {
			errorJSON(w, http.StatusBadRequest, "period is not present in this starter profile")
			return
		}
	}
	record, err := decodeSemanticWordRecord(lookup)
	if err != nil {
		errorJSON(w, http.StatusInternalServerError, err.Error())
		return
	}
	results := make([]semanticNeighborhood, 0, len(record.Neighborhoods))
	for _, neighborhood := range record.Neighborhoods {
		if period != "" && neighborhood.Period != period {
			continue
		}
		if len(neighborhood.Neighbors) > limit {
			neighborhood.Neighbors = neighborhood.Neighbors[:limit]
		}
		results = append(results, neighborhood)
	}
	writeJSON(w, http.StatusOK, map[string]any{"word": word, "model": lookup.Model,
		"dataset": lookup.Dataset, "compatibility_status": lookup.CompatibilityStatus,
		"period": period, "limit": limit, "neighborhoods": results,
		"interpretation": "Cosine neighbors are model associations in the sampled corpus, not synonyms or dictionary senses."})
}

func (a *App) semanticTrajectory(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	word, valid := semanticWordPath(r)
	if !valid {
		errorJSON(w, http.StatusBadRequest, "word path segment is required and must be at most 100 bytes")
		return
	}
	lookup, status, message := a.loadSemanticLookup(word)
	if status != http.StatusOK {
		errorJSON(w, status, message)
		return
	}
	record, err := decodeSemanticWordRecord(lookup)
	if err != nil {
		errorJSON(w, http.StatusInternalServerError, err.Error())
		return
	}
	points := make([]map[string]any, 0, len(record.Neighborhoods))
	for _, neighborhood := range record.Neighborhoods {
		points = append(points, map[string]any{"period": neighborhood.Period, "position": neighborhood.Trajectory})
	}
	writeJSON(w, http.StatusOK, map[string]any{"word": word, "model": lookup.Model,
		"dataset": lookup.Dataset, "compatibility_status": lookup.CompatibilityStatus,
		"reference_period": lookup.ReferencePeriod, "points": points,
		"projection":     "Target-local PCA projection; coordinates are not comparable between target words.",
		"interpretation": "Trajectory positions summarize model neighborhoods and do not establish semantic change."})
}

func (a *App) semanticDrift(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	word, valid := semanticWordPath(r)
	if !valid {
		errorJSON(w, http.StatusBadRequest, "word path segment is required and must be at most 100 bytes")
		return
	}
	lookup, status, message := a.loadSemanticLookup(word)
	if status != http.StatusOK {
		errorJSON(w, status, message)
		return
	}
	record, err := decodeSemanticWordRecord(lookup)
	if err != nil {
		errorJSON(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"word": word, "model": lookup.Model,
		"dataset": lookup.Dataset, "compatibility_status": lookup.CompatibilityStatus,
		"drift": record.Drift, "inference_status": record.InferenceStatus,
		"interpretation": "Cosine displacement and neighbor turnover are exploratory diagnostics for this sampled corpus, not inferential semantic-change estimates."})
}

func semanticSensitivity(dataDir, filename, word, fingerprint, model string) map[string]any {
	path := filepath.Join(dataDir, "processed", filename)
	contents, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]any{"status": "not-built"}
	}
	if err != nil || len(contents) > 32*1024*1024 {
		return map[string]any{"status": "unavailable"}
	}
	var artifact semanticSensitivityArtifact
	if err := json.Unmarshal(contents, &artifact); err != nil {
		return map[string]any{"status": "invalid"}
	}
	status := artifactFingerprintStatus(artifact.DatasetFingerprint, fingerprint)
	if status == "stale" {
		return map[string]any{"status": "stale", "model": artifact.Model, "generated_at": artifact.GeneratedAt}
	}
	if artifact.Model != "" && model != "" && artifact.Model != model {
		return map[string]any{"status": "model-mismatch", "model": artifact.Model, "generated_at": artifact.GeneratedAt}
	}
	targetAvailable := false
	result := map[string]any{"status": status, "model": artifact.Model,
		"generated_at": artifact.GeneratedAt, "interpretation": artifact.Interpretation}
	if raw, ok := artifact.Words[word]; ok {
		var target any
		if err := json.Unmarshal(raw, &target); err != nil {
			return map[string]any{"status": "invalid", "model": artifact.Model, "generated_at": artifact.GeneratedAt}
		}
		result["target_diagnostics"] = target
		targetAvailable = true
	}
	for _, candidate := range artifact.CandidateWords {
		if candidate == word {
			targetAvailable = true
			break
		}
	}
	result["target_available"] = targetAvailable
	for key, raw := range map[string]json.RawMessage{
		"neighbor_jaccard_across_halves": artifact.NeighborJaccardAcrossHalves,
		"transitions":                    artifact.Transitions,
		"split_diagnostics":              artifact.SplitDiagnostics,
		"alignment_diagnostics":          artifact.AlignmentDiagnostics,
	} {
		if len(raw) == 0 || string(raw) == "null" {
			continue
		}
		var summary any
		if err := json.Unmarshal(raw, &summary); err != nil {
			continue
		}
		result[key] = summary
	}
	if !targetAvailable && status == "complete" {
		result["status"] = "unsupported"
	}
	return result
}

func (a *App) semanticReliability(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	word, valid := semanticWordPath(r)
	if !valid {
		errorJSON(w, http.StatusBadRequest, "word path segment is required and must be at most 100 bytes")
		return
	}
	lookup, status, message := a.loadSemanticLookup(word)
	if status != http.StatusOK {
		errorJSON(w, status, message)
		return
	}
	record, err := decodeSemanticWordRecord(lookup)
	if err != nil {
		errorJSON(w, http.StatusInternalServerError, err.Error())
		return
	}
	var controls any
	if len(record.FrequencyMatchedControls) > 0 {
		if err := json.Unmarshal(record.FrequencyMatchedControls, &controls); err != nil {
			errorJSON(w, http.StatusInternalServerError, "frequency-matched control diagnostics could not be decoded")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"word": word, "model": lookup.Model,
		"dataset": lookup.Dataset, "compatibility_status": lookup.CompatibilityStatus,
		"inference_status":                 record.InferenceStatus,
		"target_excluded_anchor_rmse_mean": record.TargetExcludedAnchorRMSEMean,
		"frequency_coverage":               record.Frequency,
		"frequency_matched_controls":       controls,
		"sensitivity": map[string]any{
			"seed_stability":               semanticSensitivity(a.dataDir, "semantic-seed-stability.json", word, lookup.Dataset["dataset_fingerprint"], lookup.Model),
			"split_half_stability":         semanticSensitivity(a.dataDir, "semantic-split-half-stability.json", word, lookup.Dataset["dataset_fingerprint"], lookup.Model),
			"alignment_anchor_sensitivity": semanticSensitivity(a.dataDir, "semantic-alignment-sensitivity.json", word, lookup.Dataset["dataset_fingerprint"], lookup.Model),
			"balanced_book_resampling":     semanticSensitivity(a.dataDir, "semantic-balanced-resampling.json", word, lookup.Dataset["dataset_fingerprint"], lookup.Model),
			"leave_one_book_out":           semanticSensitivity(a.dataDir, "semantic-held-out-documents.json", word, lookup.Dataset["dataset_fingerprint"], lookup.Model),
			"period_size_sensitivity":      semanticSensitivity(a.dataDir, "semantic-period-size-sensitivity.json", word, lookup.Dataset["dataset_fingerprint"], lookup.Model),
		},
		"interpretation": "Reliability diagnostics describe sensitivity and model fit; they are not calibrated confidence intervals or population-level validation."})
}

func run() error {
	app := &App{dataDir: defaultDataDir()}
	cors, err := configuredCORS()
	if err != nil {
		return err
	}
	rateLimit, err := configuredRateLimit()
	if err != nil {
		return err
	}
	requestDeadline, err := configuredRequestTimeout()
	if err != nil {
		return err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", app.health)
	registerRemainingRoutes(mux, app)
	mux.HandleFunc("GET /api/v1/corpus", app.corpusSummary)
	mux.HandleFunc("GET /api/v1/corpus/periods", app.corpusPeriods)
	mux.HandleFunc("GET /api/v1/corpus/coverage", app.corpusCoverage)
	mux.HandleFunc("GET /api/v1/models", app.models)
	mux.HandleFunc("GET /api/v1/experiments", app.experiments)
	mux.HandleFunc("GET /api/v1/experiments/{id}", app.experimentByID)
	mux.HandleFunc("GET /api/v1/books", app.books)
	mux.HandleFunc("GET /api/v1/authors", app.authors)
	mux.HandleFunc("GET /api/v1/authors/{id}", app.authorByID)
	mux.HandleFunc("GET /api/v1/books/{id}", app.bookByID)
	mux.HandleFunc("GET /api/v1/books/{id}/passages", app.bookPassages)
	mux.HandleFunc("GET /api/v1/words/{word}/collocations", app.collocations)
	mux.HandleFunc("GET /api/v1/words/{word}/neighbors", app.semanticNeighbors)
	mux.HandleFunc("GET /api/v1/words/{word}/trajectory", app.semanticTrajectory)
	mux.HandleFunc("GET /api/v1/words/{word}/drift", app.semanticDrift)
	mux.HandleFunc("GET /api/v1/words/{word}/reliability", app.semanticReliability)
	mux.HandleFunc("GET /api/v1/search", app.search)
	mux.HandleFunc("GET /api/v1/vocabulary", app.vocabulary)
	mux.HandleFunc("GET /api/v1/concordance", app.concordance)
	mux.HandleFunc("GET /api/v1/suggestions", app.suggestions)
	mux.HandleFunc("GET /api/v1/words", app.words)
	mux.HandleFunc("GET /api/v1/words/{word}/frequency", app.wordFrequency)
	mux.HandleFunc("GET /api/v1/words/{word}", app.word)
	mux.HandleFunc("GET /api/v1/semantic/words/{word}", app.semanticWord)
	mux.HandleFunc("POST /api/v1/compare", app.compare)

	address := os.Getenv("ATLAS_API_ADDR")
	if address == "" {
		address = "127.0.0.1:8080"
	}
	server := &http.Server{Addr: address, Handler: apiMiddleware(requestTimeout(cacheResponses(app, mux), requestDeadline), cors, newAPIRateLimiter(rateLimit)), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	errCh := make(chan error, 1)
	go func() {
		log.Printf("Lexicon Atlas API listening at %s (data: %s)", address, app.dataDir)
		if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()
	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
