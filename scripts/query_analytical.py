#!/usr/bin/env python3
"""Run a read-only analytical SQL query against an exported database."""
import argparse
import json
import sys
from pathlib import Path

import duckdb


def query(database: Path, sql: str, limit: int = 100):
    if not 1 <= limit <= 10000:
        raise ValueError("limit must be between 1 and 10000")
    with duckdb.connect(str(database), read_only=True, config={"enable_external_access": "false"}) as db:
        statements = db.extract_statements(sql)
        if len(statements) != 1 or statements[0].type != duckdb.StatementType.SELECT:
            raise ValueError("exactly one SELECT statement is required")
        cursor = db.execute(sql)
        names = [column[0] for column in cursor.description]
        return [dict(zip(names, row)) for row in cursor.fetchmany(limit)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("sql")
    parser.add_argument("--limit", type=int, default=100)
    args = parser.parse_args()
    try:
        print(json.dumps(query(args.database, args.sql, args.limit), ensure_ascii=False, default=str, indent=2))
    except (ValueError, duckdb.Error) as error:
        print(error, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
