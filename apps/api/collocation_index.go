package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"sort"
)

func signedAssociationLikelihood(a, target, context, total int) float64 {
	if total == 0 {
		return 0
	}
	b, c, d := target-a, context-a, total-target-context+a
	cells := [2][2]int{{a, b}, {c, d}}
	rows, cols := [2]int{target, total - target}, [2]int{context, total - context}
	value := 0.0
	for i := range cells {
		for j, observed := range cells[i] {
			expected := float64(rows[i]) * float64(cols[j]) / float64(total)
			if observed > 0 && expected > 0 {
				value += 2 * float64(observed) * math.Log(float64(observed)/expected)
			}
		}
	}
	if float64(a) < float64(target)*float64(context)/float64(total) {
		return -value
	}
	return value
}

// indexedCollocations returns used=false when no index exists or its window differs.
func (a *App) indexedCollocations(ctx context.Context, target, period string, window, limit int, order string) (result map[string]any, used bool, err error) {
	path := filepath.Join(a.dataDir, "indexes", "collocations.sqlite")
	if _, statErr := os.Stat(path); errors.Is(statErr, os.ErrNotExist) {
		return nil, false, nil
	} else if statErr != nil {
		return nil, true, statErr
	}
	uri := (&url.URL{Scheme: "file", Path: path}).String() + "?mode=ro&immutable=1"
	db, err := sql.Open("sqlite", uri)
	if err != nil {
		return nil, true, err
	}
	defer db.Close()
	rows, err := db.QueryContext(ctx, "SELECT key, value FROM metadata")
	if err != nil {
		return nil, true, err
	}
	meta := map[string]string{}
	for rows.Next() {
		var key, value string
		if err = rows.Scan(&key, &value); err != nil {
			rows.Close()
			return nil, true, err
		}
		meta[key] = value
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, true, err
	}
	if meta["schema_version"] != "1" || meta["fingerprint"] == "" || (meta["profile"] != "full-corpus" && meta["profile"] != "partial-corpus") {
		return nil, true, errors.New("invalid collocation index metadata")
	}
	if meta["window"] != fmt.Sprint(window) {
		return nil, false, nil
	}
	periodRows, err := db.QueryContext(ctx, "SELECT period, sentences FROM periods ORDER BY period")
	if err != nil {
		return nil, true, err
	}
	type periodCount struct {
		name  string
		count int
	}
	var periods []periodCount
	for periodRows.Next() {
		var p periodCount
		if err = periodRows.Scan(&p.name, &p.count); err != nil {
			periodRows.Close()
			return nil, true, err
		}
		periods = append(periods, p)
	}
	err = periodRows.Err()
	periodRows.Close()
	if err != nil {
		return nil, true, err
	}
	if period != "" {
		found := false
		for _, p := range periods {
			if p.name == period {
				found = true
				break
			}
		}
		if !found {
			return nil, true, errCollocationPeriod
		}
	}
	var exists int
	if err = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM vocabulary WHERE word=? AND sentences>0", target).Scan(&exists); err != nil {
		return nil, true, err
	}
	if exists == 0 {
		return nil, true, errCollocationTarget
	}
	output := make([]CollocationPeriod, 0, len(periods))
	for _, p := range periods {
		if period != "" && period != p.name {
			continue
		}
		var targetCount int
		err = db.QueryRowContext(ctx, "SELECT sentences FROM vocabulary WHERE period=? AND word=?", p.name, target).Scan(&targetCount)
		if errors.Is(err, sql.ErrNoRows) {
			err = nil
		} else if err != nil {
			return nil, true, err
		}
		items := make([]Collocation, 0)
		if targetCount > 0 {
			pairs, queryErr := db.QueryContext(ctx, `SELECT a.context, a.sentences, v.sentences, a.books, a.left_pairs, a.right_pairs, a.evidence
				FROM associations a JOIN vocabulary v ON v.period=a.period AND v.word=a.context
				WHERE a.period=? AND a.target=? AND a.sentences>=2`, p.name, target)
			if queryErr != nil {
				return nil, true, queryErr
			}
			for pairs.Next() {
				var item Collocation
				var evidence string
				if err = pairs.Scan(&item.Word, &item.CooccurrenceSentences, &item.ContextWordSentences, &item.BooksContaining, &item.LeftPairs, &item.RightPairs, &evidence); err != nil {
					pairs.Close()
					return nil, true, err
				}
				item.WordSentences = targetCount
				item.PMI = math.Log2(float64(item.CooccurrenceSentences) * float64(p.count) / (float64(targetCount) * float64(item.ContextWordSentences)))
				item.PositivePMI = math.Max(0, item.PMI)
				probability := float64(item.CooccurrenceSentences) / float64(p.count)
				if probability >= 1 {
					item.NormalizedPMI = 1
				} else {
					item.NormalizedPMI = item.PMI / -math.Log2(probability)
				}
				item.LogLikelihood = signedAssociationLikelihood(item.CooccurrenceSentences, targetCount, item.ContextWordSentences, p.count)
				var passage Passage
				if err = json.Unmarshal([]byte(evidence), &passage); err != nil {
					pairs.Close()
					return nil, true, err
				}
				item.Evidence = []Passage{passage}
				items = append(items, item)
			}
			err = pairs.Err()
			pairs.Close()
			if err != nil {
				return nil, true, err
			}
		}
		sort.Slice(items, func(i, j int) bool {
			if order == "frequency" && items[i].CooccurrenceSentences != items[j].CooccurrenceSentences {
				return items[i].CooccurrenceSentences > items[j].CooccurrenceSentences
			}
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
		output = append(output, CollocationPeriod{Period: p.name, WindowTokens: window, SentenceCount: p.count, WordSentences: targetCount, Collocations: items})
	}
	return map[string]any{"word": target, "metric": "sentence-window PMI; normalized PMI uses sentences as the sample space",
		"minimum_cooccurrence_sentences": 2, "periods": output,
		"index": map[string]string{"profile": meta["profile"], "fingerprint": meta["fingerprint"]}}, true, nil
}

var (
	errCollocationPeriod = errors.New("period is not present in this collocation index")
	errCollocationTarget = errors.New("no indexed occurrence in this collocation index")
)
