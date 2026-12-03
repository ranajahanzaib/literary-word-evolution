package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	_ "modernc.org/sqlite"
)

type FullConcordance struct {
	db          *sql.DB
	directory   string
	manifest    fullConcordanceManifest
	manifestMod time.Time
	books       map[string]SourceBook
	periods     []Period
}

type fullConcordanceManifest struct {
	SchemaVersion      int    `json:"schema_version"`
	Profile            string `json:"profile"`
	Complete           bool   `json:"complete"`
	DatasetFingerprint string `json:"dataset_fingerprint"`
	MetadataSHA256     string `json:"metadata_sha256"`
	GeneratedAt        string `json:"generated_at"`
	Summary            struct {
		EligibleBookCount int `json:"eligible_book_count"`
		PassageCount      int `json:"passage_count"`
		PostingCount      int `json:"posting_count"`
	} `json:"summary"`
	Periods []struct {
		Period string `json:"period"`
		Books  int    `json:"books"`
	} `json:"periods"`
	Database struct {
		Path string `json:"path"`
	} `json:"database"`
}

func (a *App) loadFullConcordance(ctx context.Context) (*FullConcordance, error) {
	root := filepath.Join(a.dataDir, "indexes", "full-concordance")
	paths, err := filepath.Glob(filepath.Join(root, "full-corpus-*", "manifest.json"))
	if err != nil {
		return nil, fmt.Errorf("find full concordance manifests: %w", err)
	}
	var selectedPath string
	var selectedInfo os.FileInfo
	var selectedManifest fullConcordanceManifest
	for _, path := range paths {
		info, statErr := os.Stat(path)
		if statErr != nil {
			continue
		}
		contents, readErr := os.ReadFile(path)
		if readErr != nil {
			continue
		}
		var candidate fullConcordanceManifest
		if json.Unmarshal(contents, &candidate) != nil || candidate.Profile != "full-corpus" || !candidate.Complete || candidate.SchemaVersion != 1 {
			continue
		}
		if selectedPath == "" || candidate.GeneratedAt > selectedManifest.GeneratedAt {
			selectedPath, selectedInfo, selectedManifest = path, info, candidate
		}
	}
	if selectedPath == "" {
		return nil, errors.New("no complete full-corpus concordance artifact is available")
	}

	a.mu.RLock()
	if current := a.fullConcordance; current != nil && current.manifestMod.Equal(selectedInfo.ModTime()) && current.manifest.DatasetFingerprint == selectedManifest.DatasetFingerprint {
		a.mu.RUnlock()
		return current, nil
	}
	a.mu.RUnlock()

	if selectedManifest.Database.Path != "concordance.sqlite" || selectedManifest.DatasetFingerprint == "" || selectedManifest.MetadataSHA256 == "" {
		return nil, errors.New("full concordance manifest has invalid database or provenance metadata")
	}
	databasePath := filepath.Join(filepath.Dir(selectedPath), selectedManifest.Database.Path)
	if _, err := os.Stat(databasePath); err != nil {
		return nil, fmt.Errorf("full concordance database is unavailable: %w", err)
	}
	uri := (&url.URL{Scheme: "file", Path: databasePath}).String() + "?mode=ro&immutable=1"
	db, err := sql.Open("sqlite", uri)
	if err != nil {
		return nil, fmt.Errorf("open full concordance database: %w", err)
	}
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(2)
	db.SetConnMaxLifetime(5 * time.Minute)
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, fmt.Errorf("read full concordance database: %w", err)
	}
	var fingerprint, schema string
	if err := db.QueryRowContext(ctx, "SELECT value FROM metadata WHERE key='fingerprint'").Scan(&fingerprint); err != nil {
		db.Close()
		return nil, fmt.Errorf("read full concordance fingerprint: %w", err)
	}
	if err := db.QueryRowContext(ctx, "SELECT value FROM metadata WHERE key='schema_version'").Scan(&schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("read full concordance schema: %w", err)
	}
	if fingerprint != selectedManifest.DatasetFingerprint || schema != "1" {
		db.Close()
		return nil, errors.New("full concordance database fingerprint or schema does not match its complete manifest")
	}
	full := &FullConcordance{db: db, directory: filepath.Dir(selectedPath), manifest: selectedManifest,
		manifestMod: selectedInfo.ModTime(), books: make(map[string]SourceBook, selectedManifest.Summary.EligibleBookCount)}
	rows, err := db.QueryContext(ctx, "SELECT book_id,title,year,split,source_url,source_sha256 FROM books ORDER BY year,CAST(book_id AS INTEGER)")
	if err != nil {
		db.Close()
		return nil, fmt.Errorf("read full concordance book catalog: %w", err)
	}
	for rows.Next() {
		var book SourceBook
		if err := rows.Scan(&book.ID, &book.Title, &book.Year, &book.Split, &book.SourceURL, &book.SHA256); err != nil {
			rows.Close()
			db.Close()
			return nil, fmt.Errorf("decode full concordance book: %w", err)
		}
		full.books[book.ID] = book
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		db.Close()
		return nil, fmt.Errorf("read full concordance books: %w", err)
	}
	rows.Close()
	if len(full.books) != selectedManifest.Summary.EligibleBookCount || len(full.books) == 0 {
		db.Close()
		return nil, errors.New("full concordance book count does not match its complete manifest")
	}
	for _, period := range selectedManifest.Periods {
		full.periods = append(full.periods, Period{Period: period.Period, Books: period.Books})
	}
	if len(full.periods) == 0 {
		db.Close()
		return nil, errors.New("full concordance manifest has no represented periods")
	}

	a.mu.Lock()
	previous := a.fullConcordance
	a.fullConcordance = full
	a.mu.Unlock()
	if previous != nil && previous.db != nil {
		_ = previous.db.Close()
	}
	return full, nil
}

type fullConcordanceRow struct {
	PassageID string
	BookID    string
	Title     string
	Year      int
	Period    string
	Split     string
	SourceURL string
	Text      string
	StartByte int64
	EndByte   int64
	SourceSHA string
}

func validPG19BookID(value string) bool {
	if value == "" {
		return false
	}
	for _, character := range value {
		if character < '0' || character > '9' {
			return false
		}
	}
	return true
}

func verifyFullSource(ctx context.Context, path, expectedSHA string) (*os.File, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	hash := sha256.New()
	buffer := make([]byte, 1024*1024)
	for {
		if ctx.Err() != nil {
			file.Close()
			return nil, ctx.Err()
		}
		count, readErr := file.Read(buffer)
		if count > 0 {
			_, _ = hash.Write(buffer[:count])
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			file.Close()
			return nil, readErr
		}
	}
	if hex.EncodeToString(hash.Sum(nil)) != expectedSHA {
		file.Close()
		return nil, errors.New("source checksum does not match the full concordance index")
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		file.Close()
		return nil, err
	}
	return file, nil
}

func fullConcordanceSQL(queryTokens []string, mode string, period string, yearFrom, yearTo int, bookID string) (string, []any) {
	columns := `p.passage_id,p.book_id,p.title,p.year,p.period,p.split,p.source_url,p.text,p.original_start_byte,p.original_end_byte,b.source_sha256`
	conditions := []string{}
	parameters := []any{}
	if mode == "prefix" {
		conditions = append(conditions, "t.token GLOB ?")
		parameters = append(parameters, queryTokens[0]+"*")
	} else if mode == "word" {
		conditions = append(conditions, "t.token=?")
		parameters = append(parameters, queryTokens[0])
	} else {
		unique := make([]string, 0, len(queryTokens))
		seen := make(map[string]bool)
		for _, token := range queryTokens {
			if !seen[token] {
				seen[token] = true
				unique = append(unique, token)
			}
		}
		placeholders := strings.TrimRight(strings.Repeat("?,", len(unique)), ",")
		conditions = append(conditions, "p.passage_pk IN (SELECT t.passage_pk FROM postings t WHERE t.token IN ("+placeholders+") GROUP BY t.passage_pk HAVING COUNT(DISTINCT t.token)="+fmt.Sprint(len(unique))+")")
		for _, token := range unique {
			parameters = append(parameters, token)
		}
	}
	if period != "" {
		conditions = append(conditions, "p.period=?")
		parameters = append(parameters, period)
	}
	if yearFrom > 0 {
		conditions = append(conditions, "p.year>=?")
		parameters = append(parameters, yearFrom)
	}
	if yearTo > 0 {
		conditions = append(conditions, "p.year<=?")
		parameters = append(parameters, yearTo)
	}
	if bookID != "" {
		conditions = append(conditions, "p.book_id=?")
		parameters = append(parameters, bookID)
	}
	sqlText := fmt.Sprintf(`SELECT DISTINCT %s FROM passages p JOIN books b ON b.book_id=p.book_id JOIN postings t ON t.passage_pk=p.passage_pk`, columns)
	if mode == "phrase" {
		sqlText = fmt.Sprintf(`SELECT %s FROM passages p JOIN books b ON b.book_id=p.book_id`, columns)
	}
	if len(conditions) > 0 {
		sqlText += " WHERE " + strings.Join(conditions, " AND ")
	}
	sqlText += " ORDER BY p.year,CAST(p.book_id AS INTEGER),p.original_start_byte"
	return sqlText, parameters
}

func (a *App) concordanceFull(w http.ResponseWriter, r *http.Request, query, mode string,
	caseSensitive bool, contextWidth, limit, offset int, period string,
	yearFrom, yearTo int, bookID string, matcher *regexp.Regexp) {
	full, err := a.loadFullConcordance(r.Context())
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "A complete full-corpus concordance index is unavailable. Build it with make data-full.")
		return
	}
	validPeriod := period == ""
	for _, item := range full.periods {
		if item.Period == period {
			validPeriod = true
			break
		}
	}
	if !validPeriod {
		errorJSON(w, http.StatusBadRequest, "period is not present in this full-corpus concordance profile")
		return
	}
	if bookID != "" {
		if _, exists := full.books[bookID]; !exists {
			errorJSON(w, http.StatusBadRequest, "book_id is not present in this full-corpus concordance profile")
			return
		}
	}
	queryTokens := sentenceTokens(query)
	if len(queryTokens) == 0 || (mode != "phrase" && len(queryTokens) != 1) {
		errorJSON(w, http.StatusBadRequest, "query must contain searchable PG-19 word tokens")
		return
	}
	sqlText, parameters := fullConcordanceSQL(queryTokens, mode, period, yearFrom, yearTo, bookID)
	rows, err := full.db.QueryContext(r.Context(), sqlText, parameters...)
	if err != nil {
		log.Printf("query full concordance: %v", err)
		errorJSON(w, http.StatusServiceUnavailable, "The full-corpus concordance index could not complete this search.")
		return
	}
	defer rows.Close()
	results := make([]Passage, 0, limit+1)
	matched := 0
	var currentBook string
	var sourceFile *os.File
	defer func() {
		if sourceFile != nil {
			_ = sourceFile.Close()
		}
	}()
	for rows.Next() {
		if r.Context().Err() != nil {
			return
		}
		var item fullConcordanceRow
		if err := rows.Scan(&item.PassageID, &item.BookID, &item.Title, &item.Year, &item.Period,
			&item.Split, &item.SourceURL, &item.Text, &item.StartByte, &item.EndByte, &item.SourceSHA); err != nil {
			log.Printf("decode full concordance row: %v", err)
			errorJSON(w, http.StatusServiceUnavailable, "The full-corpus concordance index returned an invalid record.")
			return
		}
		book, exists := full.books[item.BookID]
		if !exists || item.SourceSHA != book.SHA256 || book.Split != item.Split || !validPG19BookID(item.BookID) || (item.Split != "train" && item.Split != "validation" && item.Split != "test") {
			errorJSON(w, http.StatusServiceUnavailable, "Full-corpus book provenance does not match its concordance index.")
			return
		}
		if currentBook != item.BookID {
			if sourceFile != nil {
				_ = sourceFile.Close()
				sourceFile = nil
			}
			sourcePath := filepath.Join(a.dataDir, "raw", "pg19", item.Split, item.BookID+".txt")
			sourceFile, err = verifyFullSource(r.Context(), sourcePath, item.SourceSHA)
			if err != nil {
				log.Printf("verify full concordance source book %s: %v", item.BookID, err)
				errorJSON(w, http.StatusServiceUnavailable, "A full-corpus source text is missing or no longer matches its indexed checksum.")
				return
			}
			currentBook = item.BookID
		}
		spanLength := item.EndByte - item.StartByte
		if item.StartByte < 0 || spanLength <= 0 || spanLength > 4*1024*1024 {
			errorJSON(w, http.StatusServiceUnavailable, "A full-corpus concordance passage has an invalid source byte range.")
			return
		}
		if _, err := sourceFile.Seek(item.StartByte, io.SeekStart); err != nil {
			errorJSON(w, http.StatusServiceUnavailable, "A full-corpus source passage could not be read.")
			return
		}
		sentenceBytes := make([]byte, int(spanLength))
		if _, err := io.ReadFull(sourceFile, sentenceBytes); err != nil || string(sentenceBytes) != item.Text {
			errorJSON(w, http.StatusServiceUnavailable, "A full-corpus source passage does not match its indexed original bytes.")
			return
		}
		indices := matcher.FindStringIndex(item.Text)
		if indices == nil {
			continue
		}
		matchStart, matchEnd := indices[0], indices[1]
		if matchStart > 0 {
			_, boundarySize := utf8.DecodeRuneInString(item.Text[matchStart:])
			matchStart += boundarySize
		}
		if matchEnd < len(item.Text) {
			_, boundarySize := utf8.DecodeLastRuneInString(item.Text[:matchEnd])
			matchEnd -= boundarySize
		}
		if matchStart < 0 || matchEnd < matchStart || matchEnd > len(item.Text) {
			continue
		}
		if matched >= offset {
			left, matchText, right := concordanceKWIC(item.Text, matcher, contextWidth)
			results = append(results, Passage{
				PassageID: item.PassageID, BookID: item.BookID, Title: item.Title, Year: item.Year,
				Text:        strings.TrimSpace(strings.Join([]string{left, matchText, right}, " ")),
				ContextLeft: left, MatchText: matchText, ContextRight: right,
				OriginalStartByte: int(item.StartByte) + matchStart,
				OriginalEndByte:   int(item.StartByte) + matchEnd,
			})
			if len(results) > limit {
				break
			}
		}
		matched++
	}
	if err := rows.Err(); err != nil {
		log.Printf("scan full concordance rows: %v", err)
		errorJSON(w, http.StatusServiceUnavailable, "The full-corpus concordance search did not finish.")
		return
	}
	hasMore := len(results) > limit
	if hasMore {
		results = results[:limit]
	}
	dataset := map[string]any{
		"name": "PG-19", "profile": "full-corpus", "source": "google-deepmind/pg19",
		"generated_at": full.manifest.GeneratedAt, "dataset_fingerprint": full.manifest.DatasetFingerprint,
		"metadata_sha256": full.manifest.MetadataSHA256, "book_count": len(full.books),
		"sample_rule": "All locally downloaded, checksum-verified PG-19 texts with source-reported dates from 1400 through 1919.",
		"date_note":   "This full-corpus index excludes texts without a source-reported year in 1400–1919; inspect its manifest for exclusions.",
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"query": query, "mode": mode, "case_sensitive": caseSensitive, "context": contextWidth,
		"period": period, "year_from": yearFrom, "year_to": yearTo, "book_id": bookID,
		"limit": limit, "offset": offset, "results": results, "has_more": hasMore,
		"source": "PG-19 full-corpus SQLite concordance index", "dataset": dataset,
		"available_periods": full.periods,
	})
}
