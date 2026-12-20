use std::io::{self, Read};
use std::path::Path;

fn option<'a>(args: &'a [String], flag: &str) -> Result<Option<&'a str>, String> {
    let positions: Vec<_> = args
        .iter()
        .enumerate()
        .filter(|(_, value)| *value == flag)
        .collect();
    if positions.len() > 1 {
        return Err(format!("duplicate option {flag}"));
    }
    match positions.first() {
        Some((index, _)) => args
            .get(index + 1)
            .filter(|s| !s.starts_with("--"))
            .map(|s| Some(s.as_str()))
            .ok_or_else(|| format!("{flag} requires a value")),
        None => Ok(None),
    }
}

fn check_options(args: &[String], values: &[&str], switches: &[&str]) -> Result<(), String> {
    let mut i = 0;
    while i < args.len() {
        if switches.contains(&args[i].as_str()) {
            i += 1;
        } else if values.contains(&args[i].as_str())
            && i + 1 < args.len()
            && !args[i + 1].starts_with("--")
        {
            i += 2;
        } else {
            return Err(format!("unknown or incomplete option {}", args[i]));
        }
    }
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("lexicon: {error}");
        std::process::exit(2);
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut arguments: Vec<String> = std::env::args().skip(1).collect();
    if let Some(i) = arguments.iter().position(|v| v == "--ids") {
        let end = (i + 1..arguments.len())
            .find(|&j| arguments[j].starts_with("--"))
            .unwrap_or(arguments.len());
        if end > i + 2 {
            let joined = arguments[i + 1..end].join(",");
            arguments.splice(i + 1..end, [joined]);
        }
    }
    match arguments.as_slice() {
        [group, command, rest @ ..] if group == "corpus" && command == "import" => {
            check_options(
                rest,
                &[
                    "--metadata",
                    "--raw-dir",
                    "--manifest",
                    "--workers",
                    "--retries",
                    "--ids",
                    "--limit",
                ],
                &["--refresh"],
            )?;
            let metadata = option(rest, "--metadata")?.unwrap_or("data/raw/pg19/metadata.csv");
            let raw = option(rest, "--raw-dir")?.unwrap_or("data/raw/pg19");
            let manifest =
                option(rest, "--manifest")?.unwrap_or("data/manifests/pg19-full-ingestion.json");
            let workers = option(rest, "--workers")?.unwrap_or("4").parse()?;
            let retries = option(rest, "--retries")?.unwrap_or("3").parse()?;
            let ids: Vec<String> = option(rest, "--ids")?
                .unwrap_or("")
                .split(',')
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect();
            let limit = option(rest, "--limit")?.map(str::parse).transpose()?;
            let result = lexicon_atlas_corpus_ingestion::import::import(
                Path::new(metadata),
                Path::new(raw),
                Path::new(manifest),
                workers,
                retries,
                &ids,
                limit,
                rest.iter().any(|v| v == "--refresh"),
            )?;
            println!("{}", serde_json::to_string_pretty(&result["summary"])?);
            if result["summary"]["failed_count"].as_u64().unwrap_or(0) > 0 {
                return Err("one or more downloads failed; rerun to resume".into());
            }
        }
        [group, command, rest @ ..]
            if (group == "index" || group == "statistics") && command == "build" =>
        {
            let mut values = vec![
                "--ingestion-manifest",
                "--raw-dir",
                "--output-root",
                "--checkpoint-root",
                "--duplicate-report",
                "--sqlite-cache-mb",
            ];
            if group == "statistics" {
                values.extend([
                    "--period-width-years",
                    "--year-from",
                    "--year-to",
                    "--batch-books",
                ]);
            }
            check_options(
                rest,
                &values,
                &["--allow-incomplete", "--exclude-exact-duplicates"],
            )?;
            let manifest = Path::new(
                option(rest, "--ingestion-manifest")?
                    .unwrap_or("data/manifests/pg19-full-ingestion.json"),
            )
            .to_owned();
            let raw = Path::new(option(rest, "--raw-dir")?.unwrap_or("data/raw/pg19")).to_owned();
            let output = option(rest, "--output-root")?
                .map(Path::new)
                .map(Path::to_owned);
            let checkpoint = option(rest, "--checkpoint-root")?
                .map(Path::new)
                .map(Path::to_owned);
            let report = option(rest, "--duplicate-report")?
                .map(Path::new)
                .map(Path::to_owned);
            let cache_mb = option(rest, "--sqlite-cache-mb")?
                .unwrap_or("256")
                .parse()?;
            let allow_partial = rest.iter().any(|v| v == "--allow-incomplete");
            let exact = rest.iter().any(|v| v == "--exclude-exact-duplicates");
            let result = if group == "index" {
                lexicon_atlas_concordance_index::build(lexicon_atlas_concordance_index::Options {
                    manifest,
                    raw,
                    output: output.unwrap_or_else(|| "data/indexes/full-concordance".into()),
                    checkpoint: checkpoint
                        .unwrap_or_else(|| "data/intermediate/full-concordance".into()),
                    allow_partial,
                    exact,
                    report,
                    cache_mb,
                })?
            } else {
                lexicon_atlas_lexical_statistics::statistics::build(
                    lexicon_atlas_lexical_statistics::statistics::Options {
                        manifest,
                        raw,
                        output: output.unwrap_or_else(|| "data/processed/full-statistics".into()),
                        checkpoint: checkpoint
                            .unwrap_or_else(|| "data/intermediate/full-statistics".into()),
                        allow_partial,
                        exact,
                        report,
                        cache_mb,
                        width: option(rest, "--period-width-years")?
                            .unwrap_or("100")
                            .parse()?,
                        from: option(rest, "--year-from")?.unwrap_or("1400").parse()?,
                        to: option(rest, "--year-to")?.unwrap_or("1919").parse()?,
                        batch: option(rest, "--batch-books")?.unwrap_or("4").parse()?,
                    },
                )?
            };
            println!("{}", serde_json::to_string_pretty(&result)?);
        }
        [group, command, rest @ ..] if group == "collocations" && command == "build" => {
            check_options(
                rest,
                &["--ingestion-manifest", "--raw-dir", "--output", "--window"],
                &["--allow-incomplete", "--include-stopwords"],
            )?;
            let result = lexicon_atlas_lexical_statistics::collocations::build(
                lexicon_atlas_lexical_statistics::collocations::Options {
                    manifest: Path::new(
                        option(rest, "--ingestion-manifest")?
                            .unwrap_or("data/manifests/pg19-full-ingestion.json"),
                    )
                    .to_owned(),
                    raw: Path::new(option(rest, "--raw-dir")?.unwrap_or("data/raw/pg19"))
                        .to_owned(),
                    output: Path::new(
                        option(rest, "--output")?.unwrap_or("data/indexes/collocations.sqlite"),
                    )
                    .to_owned(),
                    window: option(rest, "--window")?.unwrap_or("4").parse()?,
                    allow_partial: rest.iter().any(|v| v == "--allow-incomplete"),
                    include_stopwords: rest.iter().any(|v| v == "--include-stopwords"),
                },
            )?;
            println!("{}", serde_json::to_string_pretty(&result)?);
        }
        [group, command, rest @ ..] if group == "text" && command == "segment" => {
            check_options(
                rest,
                &["--path", "--book-id", "--variants", "--lemmas"],
                &["--case-sensitive"],
            )?;
            let path = option(rest, "--path")?.ok_or("text segment requires --path FILE")?;
            let id = option(rest, "--book-id")?.ok_or("text segment requires --book-id ID")?;
            let variants = option(rest, "--variants")?
                .map(|p| lexicon_atlas_text_normalization::segmentation::read_lexicon(Path::new(p)))
                .transpose()?
                .unwrap_or_default();
            let lemmas = option(rest, "--lemmas")?
                .map(|p| lexicon_atlas_text_normalization::segmentation::read_lexicon(Path::new(p)))
                .transpose()?
                .unwrap_or_default();
            let source = std::fs::read_to_string(path)?;
            let report = lexicon_atlas_text_normalization::segmentation::segment(
                &source,
                id,
                rest.iter().any(|s| s == "--case-sensitive"),
                &variants,
                &lemmas,
            );
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        [group, command, rest @ ..]
            if group == "corpus" && command == "deduplicate" && rest.len() > 2 =>
        {
            check_options(
                rest,
                &[
                    "--root",
                    "--near-threshold",
                    "--shingle-size",
                    "--passage-min",
                ],
                &[],
            )?;
            let root = option(rest, "--root")?.ok_or("corpus deduplicate requires --root DIR")?;
            let threshold: f64 = option(rest, "--near-threshold")?
                .unwrap_or("0.85")
                .parse()?;
            let size: usize = option(rest, "--shingle-size")?.unwrap_or("5").parse()?;
            let passage_min: Option<usize> =
                option(rest, "--passage-min")?.map(str::parse).transpose()?;
            let report = lexicon_atlas_corpus_ingestion::duplicates::report(
                Path::new(root),
                threshold,
                size,
                passage_min,
            )?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        [group, command] if group == "text" && command == "normalize" => {
            let mut input = String::new();
            io::stdin().read_to_string(&mut input)?;
            println!("{}", lexicon_atlas_tokenizer::normalize(&input));
        }
        [group, command] if group == "text" && command == "tokenize" => {
            let mut input = String::new();
            io::stdin().read_to_string(&mut input)?;
            println!(
                "{}",
                serde_json::to_string(&lexicon_atlas_tokenizer::tokenize(&input))?
            );
        }
        [group, command, mode] if group == "text" && command == "count" && mode == "--batch" => {
            let mut input = String::new();
            io::stdin().read_to_string(&mut input)?;
            let documents: Vec<String> = serde_json::from_str(&input)?;
            let counts = lexicon_atlas_tokenizer::count_documents(&documents);
            let reports: Vec<_> = counts
                .into_iter()
                .map(|counts| {
                    let token_count: u64 = counts.values().sum();
                    serde_json::json!({"token_count": token_count, "counts": counts})
                })
                .collect();
            println!("{}", serde_json::to_string(&reports)?);
        }
        [group, command, root_flag, root]
            if group == "corpus" && command == "inspect" && root_flag == "--root" =>
        {
            let report = lexicon_atlas_corpus_ingestion::corpus::inspect_corpus(Path::new(root))?;
            println!(
                "{}",
                serde_json::to_string_pretty(
                    &serde_json::json!({"metadata": report["metadata"], "summary": report["summary"], "source_revision": report["source_revision"]})
                )?
            );
        }
        [group, command, root_flag, root]
            if group == "corpus" && command == "deduplicate" && root_flag == "--root" =>
        {
            let report = lexicon_atlas_corpus_ingestion::corpus::inspect_corpus(Path::new(root))?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "source_revision": report["source_revision"],
                    "exact_duplicate_groups": report["exact_duplicate_groups"],
                    "summary": {
                        "exact_duplicate_group_count": report["summary"]["exact_duplicate_group_count"],
                        "exact_duplicate_file_count": report["summary"]["exact_duplicate_file_count"]
                    }
                }))?
            );
        }
        args if args.len() >= 4
            && args[0] == "corpus"
            && args[1] == "validate"
            && args[2] == "--root" =>
        {
            let root = &args[3];
            let manifest_path = match args {
                [_, _, _, _] => None,
                [_, _, _, _, flag, path] if flag == "--manifest" => Some(Path::new(path)),
                _ => {
                    return Err(
                        "usage: lexicon corpus validate --root DIR [--manifest FILE]".into(),
                    );
                }
            };
            let report = lexicon_atlas_corpus_ingestion::corpus::inspect_corpus(Path::new(root))?;
            if let Some(path) = manifest_path {
                if let Some(parent) = path
                    .parent()
                    .filter(|parent| !parent.as_os_str().is_empty())
                {
                    std::fs::create_dir_all(parent)?;
                }
                let temporary = path.with_file_name(format!(
                    "{}.part",
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .unwrap_or("manifest.json")
                ));
                std::fs::write(&temporary, serde_json::to_vec_pretty(&report)?)?;
                std::fs::rename(&temporary, path)?;
            }
            println!("{}", serde_json::to_string_pretty(&report["summary"])?);
            if report["summary"]["error_count"].as_u64().unwrap_or(0) > 0 {
                return Err(
                    "corpus validation found one or more errors; see report and manifest".into(),
                );
            }
        }
        [group, command, path_flag, path]
            if group == "artifacts" && command == "validate" && path_flag == "--path" =>
        {
            let report =
                lexicon_atlas_corpus_ingestion::corpus::validate_artifact(Path::new(path))?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        [group, command, artifact_flag, artifact]
            if group == "periods" && command == "inspect" && artifact_flag == "--artifact" =>
        {
            let path = Path::new(artifact);
            lexicon_atlas_corpus_ingestion::corpus::validate_artifact(path)?;
            let content = std::fs::read(path)?;
            let document: serde_json::Value = serde_json::from_slice(&content)?;
            let periods = document
                .get("periods")
                .ok_or("artifact does not contain periods")?;
            println!("{}", serde_json::to_string_pretty(periods)?);
        }
        [group, command, source_flag, source, output_flag, output]
            if group == "artifacts"
                && command == "publish"
                && source_flag == "--path"
                && output_flag == "--output" =>
        {
            let source_path = Path::new(source);
            let validation =
                lexicon_atlas_corpus_ingestion::corpus::validate_artifact(source_path)?;
            let output_path = Path::new(output);
            if let Some(parent) = output_path
                .parent()
                .filter(|parent| !parent.as_os_str().is_empty())
            {
                std::fs::create_dir_all(parent)?;
            }
            let temporary = output_path.with_file_name(format!(
                "{}.part",
                output_path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("artifact.json")
            ));
            std::fs::copy(source_path, &temporary)?;
            std::fs::rename(&temporary, output_path)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "published": output_path,
                    "validation": validation
                }))?
            );
        }
        [
            group,
            command,
            url_flag,
            url,
            output_flag,
            output,
            retry_flag,
            retries,
        ] if group == "corpus"
            && command == "download"
            && url_flag == "--url"
            && output_flag == "--output"
            && retry_flag == "--retries" =>
        {
            let retries: usize = retries.parse()?;
            let report = lexicon_atlas_corpus_ingestion::download::download_object(
                url,
                Path::new(output),
                retries,
            )?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        _ => {
            return Err(
                "supported commands: corpus import [--metadata FILE --raw-dir DIR --manifest FILE --workers N --retries N --ids ID,ID --limit N]; index build | statistics build [--ingestion-manifest FILE --raw-dir DIR --output-root DIR --checkpoint-root DIR --allow-incomplete --exclude-exact-duplicates --duplicate-report FILE --sqlite-cache-mb N]; collocations build [--ingestion-manifest FILE --raw-dir DIR --output FILE --window N --allow-incomplete --include-stopwords]; corpus download --url URL --output FILE --retries N; corpus inspect --root DIR; corpus validate --root DIR [--manifest FILE]; corpus deduplicate --root DIR [--near-threshold N --shingle-size N --passage-min N]; text normalize | text tokenize | text count --batch | text segment --path FILE --book-id ID [--case-sensitive --variants TSV --lemmas TSV]; periods inspect --artifact FILE; artifacts validate --path FILE; artifacts publish --path FILE --output FILE"
                    .into(),
            );
        }
    }
    Ok(())
}
