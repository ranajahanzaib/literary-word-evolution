package main

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestIndexedCollocations(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "indexes"), 0755); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(root, "indexes", "collocations.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`
CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT);
INSERT INTO metadata VALUES ('schema_version','1'),('fingerprint','fixture'),('profile','partial-corpus'),('window','4');
CREATE TABLE periods (period TEXT PRIMARY KEY, sentences INTEGER);
INSERT INTO periods VALUES ('1800s',20),('1900s',10);
CREATE TABLE vocabulary (period TEXT, word TEXT, sentences INTEGER);
INSERT INTO vocabulary VALUES ('1800s','king',5),('1800s','common',10),('1800s','rare',2),('1900s','other',2);
CREATE TABLE associations (period TEXT, target TEXT, context TEXT, sentences INTEGER, left_pairs INTEGER, right_pairs INTEGER, books INTEGER, evidence TEXT);
INSERT INTO associations VALUES
('1800s','king','common',3,1,2,2,'{"book_id":"1","text":"King common."}'),
('1800s','king','rare',2,0,2,1,'{"book_id":"2","text":"King rare."}');`)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	app := &App{dataDir: root}
	for _, tc := range []struct {
		query  string
		status int
		first  string
	}{
		{"", 200, "rare"}, {"?sort=frequency", 200, "common"},
		{"?period=1700s", 400, ""}, {"?sort=invalid", 400, ""},
	} {
		req := httptest.NewRequest("GET", "/api/v1/words/king/collocations"+tc.query, nil)
		req.SetPathValue("word", "king")
		res := httptest.NewRecorder()
		app.collocations(res, req)
		if res.Code != tc.status {
			t.Fatalf("%s: status %d: %s", tc.query, res.Code, res.Body.String())
		}
		if tc.status == 200 {
			var body struct {
				Periods []CollocationPeriod `json:"periods"`
				Index   map[string]string   `json:"index"`
			}
			if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if len(body.Periods) != 2 || body.Index["profile"] != "partial-corpus" || body.Periods[0].Collocations[0].Word != tc.first {
				t.Fatalf("%s: unexpected response %+v", tc.query, body)
			}
			if body.Periods[0].Collocations[0].Evidence[0].BookID == "" {
				t.Fatal("missing evidence")
			}
		}
	}
	req := httptest.NewRequest("GET", "/api/v1/words/missing/collocations", nil)
	req.SetPathValue("word", "missing")
	res := httptest.NewRecorder()
	app.collocations(res, req)
	if res.Code != 404 {
		t.Fatalf("missing target: %d", res.Code)
	}
	_, used, err := app.indexedCollocations(req.Context(), "king", "", 2, 12, "npmi")
	if used || err != nil {
		t.Fatalf("expected window fallback, got %v %v", used, err)
	}
}
