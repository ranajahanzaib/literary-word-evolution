use std::io::{self, Read};
use std::path::Path;

fn main() {
    if let Err(error) = run() {
        eprintln!("lexicon: {error}");
        std::process::exit(2);
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    match arguments.as_slice() {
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
            let report = lexicon_atlas_tokenizer::corpus::inspect_corpus(Path::new(root))?;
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
            let report = lexicon_atlas_tokenizer::corpus::inspect_corpus(Path::new(root))?;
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
            let report = lexicon_atlas_tokenizer::corpus::inspect_corpus(Path::new(root))?;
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
            let report = lexicon_atlas_tokenizer::corpus::validate_artifact(Path::new(path))?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        [group, command, artifact_flag, artifact]
            if group == "periods" && command == "inspect" && artifact_flag == "--artifact" =>
        {
            let path = Path::new(artifact);
            lexicon_atlas_tokenizer::corpus::validate_artifact(path)?;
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
            let validation = lexicon_atlas_tokenizer::corpus::validate_artifact(source_path)?;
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
            let report = lexicon_atlas_tokenizer::download::download_object(
                url,
                Path::new(output),
                retries,
            )?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        _ => {
            return Err(
                "supported commands: corpus download --url URL --output FILE --retries N; corpus inspect --root DIR; corpus validate --root DIR [--manifest FILE]; corpus deduplicate --root DIR; text normalize | text tokenize | text count --batch; periods inspect --artifact FILE; artifacts validate --path FILE; artifacts publish --path FILE --output FILE"
                    .into(),
            );
        }
    }
    Ok(())
}
