package main

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

func registerRemainingRoutes(mux *http.ServeMux, app *App) {
	mux.HandleFunc("GET /api/v1/health", app.health)
	mux.HandleFunc("GET /api/v1/words/{word}/contexts", app.wordContexts)
	mux.HandleFunc("GET /api/v1/words/{word}/authors", app.wordAuthors)
	mux.HandleFunc("POST /api/v1/exports", app.exports)
}

func requestWord(r *http.Request) (string, bool) {
	word := strings.ToLower(strings.TrimSpace(r.PathValue("word")))
	return word, word != "" && len(word) <= 80 && !strings.ContainsAny(word, "/\x00\r\n")
}

func (a *App) wordContexts(w http.ResponseWriter, r *http.Request) {
	word, ok := requestWord(r)
	if !ok {
		errorJSON(w, http.StatusBadRequest, "word must contain 1 to 80 bytes")
		return
	}
	query := url.Values{"q": {word}}
	for _, key := range []string{"period", "context", "limit", "offset"} {
		if value := r.URL.Query().Get(key); value != "" {
			query.Set(key, value)
		}
	}
	cloned := r.Clone(r.Context())
	cloned.URL = &url.URL{Path: "/api/v1/concordance", RawQuery: query.Encode()}
	capture := newResponseCapture()
	a.concordance(capture, cloned)
	if r.Context().Err() != nil {
		return
	}
	if capture.status != http.StatusOK {
		copyHeaders(w.Header(), capture.header)
		w.WriteHeader(capture.status)
		_, _ = w.Write(capture.body.Bytes())
		return
	}
	var result map[string]any
	if err := json.Unmarshal(capture.body.Bytes(), &result); err != nil {
		errorJSON(w, http.StatusInternalServerError, "unable to encode context results")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "starter corpus is unavailable")
		return
	}
	urls := make(map[string]string, len(corpus.Dataset.Books))
	for _, book := range corpus.Dataset.Books {
		urls[book.ID] = book.SourceURL
	}
	if results, ok := result["results"].([]any); ok {
		for _, item := range results {
			if passage, ok := item.(map[string]any); ok {
				id, _ := passage["book_id"].(string)
				passage["source_url"] = urls[id]
			}
		}
	}
	writeJSON(w, http.StatusOK, result)
}

type wordAuthor struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	Count           int     `json:"count"`
	BooksSampled    int     `json:"books_sampled"`
	BooksContaining int     `json:"books_containing"`
	EligibleTokens  int64   `json:"eligible_tokens"`
	PerMillion      float64 `json:"per_million"`
}

func (a *App) wordAuthors(w http.ResponseWriter, r *http.Request) {
	word, ok := requestWord(r)
	if !ok {
		errorJSON(w, http.StatusBadRequest, "word must contain 1 to 80 bytes")
		return
	}
	limit, offset, err := parsePagination(r, 50, 100)
	if err != nil {
		errorJSON(w, http.StatusBadRequest, err.Error())
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "starter corpus is unavailable")
		return
	}
	period := r.URL.Query().Get("period")
	if period != "" && !containsPeriod(corpus.Periods, period) {
		errorJSON(w, http.StatusBadRequest, "period is not present in this starter profile")
		return
	}
	if _, found := corpus.Analyses[word]; !found {
		errorJSON(w, http.StatusNotFound, "no indexed occurrence in the starter sample")
		return
	}
	counts, found := corpus.DocumentCounts[word]
	if !found || len(counts) != len(corpus.Dataset.Books) {
		errorJSON(w, http.StatusUnprocessableEntity, "per-book counts are unavailable for this term")
		return
	}
	if corpus.Dataset.BibliographicMetadataSHA == "" {
		errorJSON(w, http.StatusServiceUnavailable, "bibliographic metadata is unavailable")
		return
	}
	byAuthor := make(map[string]*wordAuthor)
	for index, book := range corpus.Dataset.Books {
		if r.Context().Err() != nil {
			return
		}
		if period != "" && periodForYear(book.Year, corpus.Dataset.FrequencyPeriodWidthYears) != period {
			continue
		}
		seen := make(map[string]bool)
		for _, author := range book.Authors {
			if author.Role != "author" || author.ID == "" || author.Name == "" || seen[author.ID] {
				continue
			}
			seen[author.ID] = true
			row := byAuthor[author.ID]
			if row == nil {
				row = &wordAuthor{ID: author.ID, Name: author.Name}
				byAuthor[author.ID] = row
			}
			row.BooksSampled++
			row.EligibleTokens += book.Tokens
			row.Count += counts[index]
			if counts[index] > 0 {
				row.BooksContaining++
			}
		}
	}
	rows := make([]wordAuthor, 0, len(byAuthor))
	for _, row := range byAuthor {
		if row.Count == 0 {
			continue
		}
		if row.EligibleTokens > 0 {
			row.PerMillion = float64(row.Count) * 1_000_000 / float64(row.EligibleTokens)
		}
		rows = append(rows, *row)
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].Count != rows[j].Count {
			return rows[i].Count > rows[j].Count
		}
		return rows[i].ID < rows[j].ID
	})
	total := len(rows)
	start := min(offset, total)
	end := min(start+limit, total)
	writeJSON(w, http.StatusOK, map[string]any{
		"word": word, "period": period, "authors": rows[start:end], "total": total,
		"limit": limit, "offset": offset, "has_more": end < total,
		"dataset":        exportDataset(corpus.Dataset),
		"interpretation": "Books and tokens are fully attributed to each cataloged author; rates describe the selected sample.",
	})
}

type exportRequest struct {
	Kind    string   `json:"kind"`
	Format  string   `json:"format"`
	Word    string   `json:"word,omitempty"`
	Words   []string `json:"words,omitempty"`
	Period  string   `json:"period,omitempty"`
	Limit   *int     `json:"limit,omitempty"`
	Offset  *int     `json:"offset,omitempty"`
	Context *int     `json:"context,omitempty"`
}

func exportDataset(d Dataset) map[string]any {
	return map[string]any{
		"name": d.Name, "profile": d.Profile, "source": d.Source, "revision": d.Revision,
		"dataset_fingerprint": d.DatasetFingerprint, "metadata_sha256": d.MetadataSHA,
		"bibliographic_metadata_sha256": d.BibliographicMetadataSHA,
		"bibliographic_metadata_source": d.BibliographicMetadataSource,
		"sample_rule":                   d.SampleRule, "date_note": d.DateNote,
		"frequency_period_width_years": d.FrequencyPeriodWidthYears,
		"observed_date_range":          d.ObservedDateRange,
	}
}

func decodeExportRequest(w http.ResponseWriter, r *http.Request) (exportRequest, bool) {
	var input exportRequest
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&input)
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		errorJSON(w, http.StatusRequestEntityTooLarge, "export request must be at most 4096 bytes")
		return input, false
	}
	if err != nil {
		errorJSON(w, http.StatusBadRequest, "export request must be a valid JSON object")
		return input, false
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		if errors.As(err, &tooLarge) {
			errorJSON(w, http.StatusRequestEntityTooLarge, "export request must be at most 4096 bytes")
			return input, false
		}
		errorJSON(w, http.StatusBadRequest, "export request must contain one JSON object")
		return input, false
	}
	if input.Format != "json" && input.Format != "csv" {
		errorJSON(w, http.StatusBadRequest, "format must be json or csv")
		return input, false
	}
	if input.Kind != "frequency" && input.Kind != "contexts" && input.Kind != "authors" && input.Kind != "comparison" {
		errorJSON(w, http.StatusBadRequest, "kind must be frequency, contexts, authors, or comparison")
		return input, false
	}
	if (input.Kind != "comparison" && (input.Word == "" || len(input.Words) != 0)) ||
		(input.Kind == "comparison" && (input.Word != "" || len(input.Words) < 2 || len(input.Words) > 4)) {
		errorJSON(w, http.StatusBadRequest, "provide word for a single-term export or 2 to 4 words for comparison")
		return input, false
	}
	if (input.Kind != "contexts" && input.Kind != "authors" && (input.Limit != nil || input.Offset != nil)) ||
		(input.Kind != "contexts" && input.Context != nil) {
		errorJSON(w, http.StatusBadRequest, "pagination applies to contexts and authors; context applies to contexts")
		return input, false
	}
	return input, true
}

func (a *App) exports(w http.ResponseWriter, r *http.Request) {
	input, ok := decodeExportRequest(w, r)
	if !ok {
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "starter corpus is unavailable")
		return
	}
	if input.Period != "" && !containsPeriod(corpus.Periods, input.Period) {
		errorJSON(w, http.StatusBadRequest, "period is not present in this starter profile")
		return
	}
	input.Word = strings.ToLower(strings.TrimSpace(input.Word))
	if input.Kind != "comparison" && (input.Word == "" || len(input.Word) > 80 || strings.ContainsAny(input.Word, "/\x00\r\n")) {
		errorJSON(w, http.StatusBadRequest, "word must contain 1 to 80 bytes")
		return
	}
	query := url.Values{}
	if input.Period != "" {
		query.Set("period", input.Period)
	}
	for key, value := range map[string]*int{"limit": input.Limit, "offset": input.Offset, "context": input.Context} {
		if value != nil {
			query.Set(key, strconv.Itoa(*value))
		}
	}
	cloned := r.Clone(r.Context())
	cloned.Method = http.MethodGet
	cloned.URL = &url.URL{Path: "/api/v1/export", RawQuery: query.Encode()}
	cloned.SetPathValue("word", input.Word)
	capture := newResponseCapture()
	switch input.Kind {
	case "frequency":
		a.wordFrequency(capture, cloned)
	case "contexts":
		a.wordContexts(capture, cloned)
	case "authors":
		a.wordAuthors(capture, cloned)
	case "comparison":
		comparison := compareRequest{Words: input.Words}
		if input.Period != "" {
			comparison.Periods = []string{input.Period}
		}
		body, _ := json.Marshal(comparison)
		cloned.Method = http.MethodPost
		cloned.Body = io.NopCloser(bytes.NewReader(body))
		a.compare(capture, cloned)
	}
	if r.Context().Err() != nil {
		return
	}
	if capture.status != http.StatusOK {
		copyHeaders(w.Header(), capture.header)
		w.WriteHeader(capture.status)
		_, _ = w.Write(capture.body.Bytes())
		return
	}
	var data map[string]any
	decoder := json.NewDecoder(bytes.NewReader(capture.body.Bytes()))
	decoder.UseNumber()
	if err := decoder.Decode(&data); err != nil {
		errorJSON(w, http.StatusInternalServerError, "unable to encode export")
		return
	}
	provenance := map[string]any{
		"dataset": exportDataset(corpus.Dataset), "generated_at": time.Now().UTC().Format(time.RFC3339),
		"metric": "observed counts and rates per million eligible tokens where applicable",
		"model":  nil, "alignment": nil, "source_citation": corpus.Dataset.Source,
	}
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", input.Kind+"."+input.Format))
	w.Header().Set("Cache-Control", "no-store")
	if input.Format == "json" {
		writeJSON(w, http.StatusOK, map[string]any{"configuration": input, "provenance": provenance, "data": data})
		return
	}
	rows, columns := exportCSVRows(input.Kind, data, input.Word)
	provenanceJSON, _ := json.Marshal(provenance)
	configJSON, _ := json.Marshal(input)
	var output bytes.Buffer
	writer := csv.NewWriter(&output)
	_ = writer.Write(append([]string{"record_type", "configuration", "provenance"}, columns...))
	_ = writer.Write(append([]string{"provenance", string(configJSON), string(provenanceJSON)}, make([]string, len(columns))...))
	for _, row := range rows {
		record := []string{"data", string(configJSON), string(provenanceJSON)}
		for _, column := range columns {
			record = append(record, csvCell(row[column]))
		}
		_ = writer.Write(record)
	}
	writer.Flush()
	if err := writer.Error(); err != nil {
		errorJSON(w, http.StatusInternalServerError, "unable to encode CSV")
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(output.Bytes())
}

func csvCell(value any) string {
	if value == nil {
		return ""
	}
	text := fmt.Sprint(value)
	if _, numeric := value.(json.Number); !numeric {
		trimmed := strings.TrimLeft(text, " \t\r\n")
		if trimmed != "" && strings.ContainsRune("=+-@", rune(trimmed[0])) {
			return "'" + text
		}
	}
	return text
}

func exportCSVRows(kind string, data map[string]any, word string) ([]map[string]any, []string) {
	var rows []map[string]any
	add := func(items any, prefix map[string]any) {
		list, _ := items.([]any)
		for _, item := range list {
			if values, ok := item.(map[string]any); ok {
				row := make(map[string]any, len(values)+len(prefix))
				for key, value := range values {
					row[key] = value
				}
				for key, value := range prefix {
					row[key] = value
				}
				rows = append(rows, row)
			}
		}
	}
	frequencyColumns := []string{"word", "period", "count", "tokens", "per_million", "books_containing", "books_sampled", "authors_sampled", "authors_containing", "author_prevalence", "author_prevalence_status", "book_balanced_per_million", "bootstrap_95_low", "bootstrap_95_high", "uncertainty_status"}
	switch kind {
	case "frequency":
		add(data["frequency"], map[string]any{"word": word})
		return rows, frequencyColumns
	case "contexts":
		add(data["results"], map[string]any{"word": word, "period": data["period"]})
		return rows, []string{"word", "period", "passage_id", "book_id", "title", "year", "source_url", "text", "context_left", "match_text", "context_right", "original_start_byte", "original_end_byte"}
	case "authors":
		add(data["authors"], map[string]any{"word": word, "period": data["period"]})
		return rows, []string{"word", "period", "id", "name", "count", "books_sampled", "books_containing", "eligible_tokens", "per_million"}
	case "comparison":
		series, _ := data["series"].([]any)
		for _, item := range series {
			if entry, ok := item.(map[string]any); ok {
				add(entry["frequency"], map[string]any{"word": entry["word"]})
			}
		}
		return rows, frequencyColumns
	}
	return rows, nil
}
