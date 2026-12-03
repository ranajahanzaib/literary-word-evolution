package main

import (
	"math"
	"net/http"
	"regexp"
	"sort"
)

type authorGroup struct {
	ID      string
	Name    string
	Indexes []int
}

type AuthorPeriodCoverage struct {
	Period string `json:"period"`
	Books  int    `json:"books"`
	Tokens int64  `json:"tokens"`
}

type AuthorSummary struct {
	ID                      string                 `json:"id"`
	Name                    string                 `json:"name"`
	Books                   []SourceBook           `json:"books"`
	BookCount               int                    `json:"book_count"`
	TotalObservedTokens     int64                  `json:"total_observed_tokens"`
	VocabularySize          int                    `json:"vocabulary_size"`
	MATTR1000               *float64               `json:"mattr_1000"`
	PublicationDistribution []AuthorPeriodCoverage `json:"publication_distribution"`
}

type AuthorDistinctiveWord struct {
	Word        string  `json:"word"`
	Count       int     `json:"count"`
	BookSupport int     `json:"book_support"`
	PerMillion  float64 `json:"per_million"`
	LogOddsZ    float64 `json:"log_odds_z"`
}

type SharedAuthor struct {
	ID                   string  `json:"id"`
	Name                 string  `json:"name"`
	SharedVocabularySize int     `json:"shared_vocabulary_size"`
	Jaccard              float64 `json:"jaccard"`
}

var authorIDPattern = regexp.MustCompile(`^author-[a-f0-9]{16}$`)

func authorGroups(corpus *Corpus) []authorGroup {
	groups := make(map[string]*authorGroup)
	for index, book := range corpus.Dataset.Books {
		for _, author := range book.Authors {
			if author.Role != "author" || author.ID == "" || author.Name == "" {
				continue
			}
			group := groups[author.ID]
			if group == nil {
				group = &authorGroup{ID: author.ID, Name: author.Name}
				groups[author.ID] = group
			}
			group.Indexes = append(group.Indexes, index)
		}
	}
	result := make([]authorGroup, 0, len(groups))
	for _, group := range groups {
		result = append(result, *group)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Name < result[j].Name })
	return result
}

func authorSummaries(corpus *Corpus) []AuthorSummary {
	groups := authorGroups(corpus)
	result := make([]AuthorSummary, 0, len(groups))
	for _, group := range groups {
		books := make([]SourceBook, 0, len(group.Indexes))
		tokens := int64(0)
		mattr := 0.0
		mattrCount := 0
		periods := make(map[string]*AuthorPeriodCoverage)
		for _, index := range group.Indexes {
			book := corpus.Dataset.Books[index]
			books = append(books, book)
			tokens += book.Tokens
			if book.MATTR1000 != nil {
				mattr += *book.MATTR1000
				mattrCount++
			}
			period := periodForYear(book.Year, corpus.Dataset.FrequencyPeriodWidthYears)
			row := periods[period]
			if row == nil {
				row = &AuthorPeriodCoverage{Period: period}
				periods[period] = row
			}
			row.Books++
			row.Tokens += book.Tokens
		}
		vocabulary := 0
		for _, counts := range corpus.DocumentCounts {
			for _, index := range group.Indexes {
				if index < len(counts) && counts[index] > 0 {
					vocabulary++
					break
				}
			}
		}
		coverage := make([]AuthorPeriodCoverage, 0, len(periods))
		for _, row := range periods {
			coverage = append(coverage, *row)
		}
		sort.Slice(coverage, func(i, j int) bool { return coverage[i].Period < coverage[j].Period })
		var average *float64
		if mattrCount > 0 {
			value := mattr / float64(mattrCount)
			average = &value
		}
		result = append(result, AuthorSummary{ID: group.ID, Name: group.Name, Books: books,
			BookCount: len(books), TotalObservedTokens: tokens, VocabularySize: vocabulary,
			MATTR1000: average, PublicationDistribution: coverage})
	}
	return result
}

func (a *App) authors(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built")
		return
	}
	if corpus.Dataset.BibliographicMetadataSHA == "" {
		errorJSON(w, http.StatusServiceUnavailable, "Project Gutenberg bibliographic metadata is not available in this corpus profile")
		return
	}
	profiles := authorSummaries(corpus)
	writeJSON(w, http.StatusOK, map[string]any{"authors": profiles, "total": len(profiles), "provenance": map[string]any{
		"catalog_source": corpus.Dataset.BibliographicMetadataSource, "catalog_sha256": corpus.Dataset.BibliographicMetadataSHA,
		"dataset_fingerprint": corpus.Dataset.DatasetFingerprint, "sample_rule": corpus.Dataset.SampleRule,
		"interpretation":    "Profiles describe author entries in this PG-19 sample, not lifetime output. A shared-author book is fully attributed to each listed author.",
		"lexical_diversity": "Mean per-book MATTR with 1,000-token windows advanced by 100 tokens; shorter books use their full sequence.",
	}})
}

func (a *App) authorByID(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		errorJSON(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	id := r.PathValue("id")
	if !authorIDPattern.MatchString(id) {
		errorJSON(w, http.StatusBadRequest, "author id has an invalid format")
		return
	}
	corpus, err := a.loadCorpus()
	if err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "PG-19 starter artifact is not built")
		return
	}
	if corpus.Dataset.BibliographicMetadataSHA == "" {
		errorJSON(w, http.StatusServiceUnavailable, "Project Gutenberg bibliographic metadata is not available in this corpus profile")
		return
	}
	groups := authorGroups(corpus)
	var target *authorGroup
	for index := range groups {
		if groups[index].ID == id {
			target = &groups[index]
			break
		}
	}
	if target == nil {
		errorJSON(w, http.StatusNotFound, "author is not represented in this corpus profile")
		return
	}
	profiles := authorSummaries(corpus)
	var summary *AuthorSummary
	for index := range profiles {
		if profiles[index].ID == id {
			summary = &profiles[index]
			break
		}
	}
	if summary == nil {
		errorJSON(w, http.StatusNotFound, "author is not represented in this corpus profile")
		return
	}
	targetSet := make(map[int]bool, len(target.Indexes))
	for _, index := range target.Indexes {
		targetSet[index] = true
	}
	otherIndexes := make([]int, 0, len(corpus.Dataset.Books)-len(target.Indexes))
	for index := range corpus.Dataset.Books {
		if !targetSet[index] {
			otherIndexes = append(otherIndexes, index)
		}
	}
	targetTokens, otherTokens := int64(0), int64(0)
	for _, index := range target.Indexes {
		targetTokens += corpus.Dataset.Books[index].Tokens
	}
	for _, index := range otherIndexes {
		otherTokens += corpus.Dataset.Books[index].Tokens
	}
	const priorStrength = 1000.0
	words := make([]AuthorDistinctiveWord, 0)
	for word, counts := range corpus.DocumentCounts {
		count, otherCount, bookSupport := 0, 0, 0
		for _, index := range target.Indexes {
			if index >= len(counts) {
				continue
			}
			count += counts[index]
			if counts[index] > 0 {
				bookSupport++
			}
		}
		if count < 5 || bookSupport < 2 || targetTokens <= int64(count) || otherTokens == 0 {
			continue
		}
		for _, index := range otherIndexes {
			if index < len(counts) {
				otherCount += counts[index]
			}
		}
		pooled := int64(count + otherCount)
		alpha := priorStrength * float64(pooled) / float64(max(int64(1), targetTokens+otherTokens))
		delta := math.Log(float64(count)+alpha) - math.Log(float64(targetTokens)-float64(count)+priorStrength-alpha) -
			(math.Log(float64(otherCount)+alpha) - math.Log(float64(otherTokens)-float64(otherCount)+priorStrength-alpha))
		variance := 1/(float64(count)+alpha) + 1/(float64(otherCount)+alpha)
		if variance <= 0 || math.IsNaN(variance) || math.IsInf(variance, 0) {
			continue
		}
		words = append(words, AuthorDistinctiveWord{Word: word, Count: count, BookSupport: bookSupport,
			PerMillion: float64(count) * 1_000_000 / float64(targetTokens), LogOddsZ: delta / math.Sqrt(variance)})
	}
	sort.Slice(words, func(i, j int) bool {
		if words[i].LogOddsZ == words[j].LogOddsZ {
			if words[i].Count == words[j].Count {
				return words[i].Word < words[j].Word
			}
			return words[i].Count > words[j].Count
		}
		return words[i].LogOddsZ > words[j].LogOddsZ
	})
	if len(words) > 30 {
		words = words[:30]
	}

	vocabulary := make(map[string]map[string]bool, len(groups))
	for _, group := range groups {
		set := make(map[string]bool)
		for word, counts := range corpus.DocumentCounts {
			for _, index := range group.Indexes {
				if index < len(counts) && counts[index] > 0 {
					set[word] = true
					break
				}
			}
		}
		vocabulary[group.ID] = set
	}
	shared := make([]SharedAuthor, 0, len(groups)-1)
	for _, group := range groups {
		if group.ID == id {
			continue
		}
		other := vocabulary[group.ID]
		overlap := 0
		for word := range vocabulary[id] {
			if other[word] {
				overlap++
			}
		}
		union := len(vocabulary[id]) + len(other) - overlap
		jaccard := 0.0
		if union > 0 {
			jaccard = float64(overlap) / float64(union)
		}
		shared = append(shared, SharedAuthor{ID: group.ID, Name: group.Name, SharedVocabularySize: overlap, Jaccard: jaccard})
	}
	sort.Slice(shared, func(i, j int) bool {
		if shared[i].Jaccard == shared[j].Jaccard {
			return shared[i].SharedVocabularySize > shared[j].SharedVocabularySize
		}
		return shared[i].Jaccard > shared[j].Jaccard
	})
	if len(shared) > 10 {
		shared = shared[:10]
	}
	writeJSON(w, http.StatusOK, map[string]any{"author": summary, "distinctive_vocabulary": words,
		"distinctive_method": "Smoothed log-odds z-score with a 1,000-token Dirichlet prior strength; terms require at least five occurrences across at least two sampled books. Shared-author books are fully counted for each listed author.",
		"shared_authors":     shared, "collocations": map[string]string{"status": "unavailable", "note": "Author-stratified collocation artifacts have not been built."},
		"provenance": map[string]any{"catalog_source": corpus.Dataset.BibliographicMetadataSource,
			"catalog_sha256": corpus.Dataset.BibliographicMetadataSHA, "dataset_fingerprint": corpus.Dataset.DatasetFingerprint,
			"sample_rule": corpus.Dataset.SampleRule}})
}
