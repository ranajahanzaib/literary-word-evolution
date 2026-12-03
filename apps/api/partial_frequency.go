package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type partialStatisticsManifest struct {
	SchemaVersion      int    `json:"schema_version"`
	Profile            string `json:"profile"`
	Complete           bool   `json:"complete"`
	DatasetFingerprint string `json:"dataset_fingerprint"`
	MetadataSHA256     string `json:"metadata_sha256"`
	GeneratedAt        string `json:"generated_at"`
	Checkpoint         string `json:"checkpoint"`
	Summary            struct {
		MetadataIdentifierCount int   `json:"metadata_identifier_count"`
		EligibleBookCount       int   `json:"eligible_book_count"`
		EligibleTokenCount      int64 `json:"eligible_token_count"`
		ExcludedRecordCount     int   `json:"excluded_record_count"`
	} `json:"summary"`
	Periods []struct {
		Period string `json:"period"`
		Books  int    `json:"books"`
		Tokens int64  `json:"tokens"`
	} `json:"periods"`
	ExcludedRecords []struct {
		ID     string `json:"id"`
		Reason string `json:"reason"`
	} `json:"excluded_records"`
}

func (a *App) partialStatisticsArtifact() (partialStatisticsManifest, string, error) {
	paths, err := filepath.Glob(filepath.Join(a.dataDir, "processed", "full-statistics", "partial-corpus-*", "manifest.json"))
	if err != nil {
		return partialStatisticsManifest{}, "", err
	}
	sort.Slice(paths, func(i, j int) bool {
		left, leftErr := os.Stat(paths[i])
		right, rightErr := os.Stat(paths[j])
		if leftErr != nil || rightErr != nil {
			return paths[i] > paths[j]
		}
		return left.ModTime().After(right.ModTime())
	})
	for _, path := range paths {
		contents, readErr := os.ReadFile(path)
		if readErr != nil {
			continue
		}
		var manifest partialStatisticsManifest
		if json.Unmarshal(contents, &manifest) != nil || manifest.Profile != "partial-corpus" || manifest.Complete ||
			manifest.SchemaVersion != 2 || manifest.DatasetFingerprint == "" || manifest.MetadataSHA256 == "" || manifest.Checkpoint == "" {
			continue
		}
		return manifest, path, nil
	}
	return partialStatisticsManifest{}, "", errors.New("no valid partial statistics manifest is available")
}

func (a *App) partialStatisticsDatabasePath(checkpoint string) (string, error) {
	relative := filepath.Clean(checkpoint)
	if filepath.IsAbs(relative) || relative == "." || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return "", errors.New("partial statistics checkpoint path is invalid")
	}
	if strings.HasPrefix(relative, "data"+string(filepath.Separator)) {
		relative = strings.TrimPrefix(relative, "data"+string(filepath.Separator))
	}
	if !strings.HasPrefix(relative, filepath.Join("intermediate", "full-statistics")+string(filepath.Separator)) || filepath.Ext(relative) != ".sqlite" {
		return "", errors.New("partial statistics checkpoint path is outside its expected directory")
	}
	root, err := filepath.Abs(a.dataDir)
	if err != nil {
		return "", err
	}
	path := filepath.Join(root, relative)
	resolved, err := filepath.Rel(root, path)
	if err != nil || resolved == ".." || strings.HasPrefix(resolved, ".."+string(filepath.Separator)) {
		return "", errors.New("partial statistics checkpoint path escapes the data directory")
	}
	return path, nil
}

func (a *App) partialWordFrequency(w http.ResponseWriter, r *http.Request, word, selectedPeriod string) {
	manifest, _, err := a.partialStatisticsArtifact()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "A verified partial PG-19 frequency profile is unavailable.")
		return
	}
	checkpoint, err := a.partialStatisticsDatabasePath(manifest.Checkpoint)
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "The partial PG-19 frequency checkpoint path is invalid.")
		return
	}
	if _, err := os.Stat(checkpoint); err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "The partial PG-19 frequency checkpoint is unavailable.")
		return
	}
	uri := (&url.URL{Scheme: "file", Path: checkpoint}).String() + "?mode=ro"
	db, err := sql.Open("sqlite", uri)
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "The partial PG-19 frequency checkpoint could not be opened.")
		return
	}
	defer db.Close()
	db.SetMaxOpenConns(2)
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "The partial PG-19 frequency checkpoint could not be read.")
		return
	}
	var fingerprint, schema string
	if err := db.QueryRowContext(ctx, "SELECT value FROM run_metadata WHERE key='fingerprint'").Scan(&fingerprint); err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "The partial PG-19 frequency checkpoint has no provenance record.")
		return
	}
	if err := db.QueryRowContext(ctx, "SELECT value FROM run_metadata WHERE key='schema_version'").Scan(&schema); err != nil ||
		fingerprint != manifest.DatasetFingerprint || schema != "2" {
		errorJSON(w, http.StatusServiceUnavailable, "The partial PG-19 frequency checkpoint does not match its manifest.")
		return
	}

	points := make([]FrequencyPoint, 0, len(manifest.Periods))
	found := false
	for _, period := range manifest.Periods {
		if selectedPeriod != "" && selectedPeriod != period.Period {
			continue
		}
		var count, booksContaining int64
		queryErr := db.QueryRowContext(ctx, `SELECT COALESCE(SUM(count),0),COUNT(*)
			FROM document_counts WHERE period=? AND term=?`, period.Period, word).Scan(&count, &booksContaining)
		if queryErr != nil {
			errorJSON(w, http.StatusServiceUnavailable, "The partial PG-19 frequency query did not complete.")
			return
		}
		if count > 0 {
			found = true
		}
		perMillion := 0.0
		if period.Tokens > 0 {
			perMillion = float64(count) / float64(period.Tokens) * 1_000_000
		}
		points = append(points, FrequencyPoint{Period: period.Period, Count: int(count), Tokens: period.Tokens,
			BooksContaining: int(booksContaining), PerMillion: perMillion, BooksSampled: period.Books,
			UncertaintyStatus: "unavailable: partial profile has no book-resampling uncertainty artifact"})
	}
	if selectedPeriod != "" && len(points) == 0 {
		errorJSON(w, http.StatusBadRequest, "period is not present in the partial PG-19 profile")
		return
	}
	if !found {
		errorJSON(w, http.StatusNotFound, "no indexed occurrence in the partial PG-19 profile")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"word": word, "period": selectedPeriod, "frequency": points,
		"dataset": map[string]any{"name": "PG-19", "profile": "partial-corpus", "source": "google-deepmind/pg19",
			"dataset_fingerprint": manifest.DatasetFingerprint, "metadata_sha256": manifest.MetadataSHA256,
			"generated_at": manifest.GeneratedAt, "complete": false,
			"book_count": manifest.Summary.EligibleBookCount, "token_count": manifest.Summary.EligibleTokenCount,
			"metadata_identifier_count": manifest.Summary.MetadataIdentifierCount,
			"excluded_record_count":     manifest.Summary.ExcludedRecordCount,
			"excluded_records":          manifest.ExcludedRecords,
			"interpretation":            "Frequency describes checksum-verified UTF-8-valid PG-19 texts in this partial profile. The source manifest is incomplete; these results are not complete PG-19 coverage."}})
}
