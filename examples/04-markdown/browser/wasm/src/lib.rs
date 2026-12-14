use relate::{execute_wire, Database, OpenMode, OpenOptions};
use relate_storage::{atomic_write, MemoryVfs, SnapshotCodecKind};
use std::{collections::BTreeMap, sync::Arc, time::Duration};
use wasm_bindgen::prelude::*;

// A fresh filesystem per run. Relate reads the actual Markdown bytes, including
// the frontmatter, and resolves the links before executing the statement.
#[wasm_bindgen]
pub fn query(files_json: &str, statement: &str) -> Result<String, JsError> {
    let files: BTreeMap<String, String> = serde_json::from_str(files_json)?;
    let fs = Arc::new(MemoryVfs::new());
    for (path, text) in files {
        atomic_write(fs.as_ref(), &path, text.as_bytes())?;
    }
    let db = Database::open_vfs(
        fs,
        OpenOptions {
            snapshot_codec: Some(SnapshotCodecKind::Markdown),
            mode: OpenMode::ReadOnly,
            markdown_body_properties: Some(relate_storage::MarkdownBodyProperties::parse(
                "body;Memory=instruction,evidence",
            )?),
            ..Default::default()
        },
    )?;
    let mut conn = db.connect()?;
    conn.set_statement_timeout(Some(Duration::from_secs(2)));
    Ok(execute_wire(&mut conn, statement, None).to_string())
}
