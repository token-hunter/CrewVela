use anyhow::{ensure, Context, Result};
use calamine::{Data, Reader, Xlsx};
use serde::Serialize;
use std::fs::File;
use std::io::{BufReader, Seek};

const MAX_ROWS: usize = 100;
const MAX_COLUMNS: usize = 24;
const MAX_CELL_CHARS: usize = 240;
const MAX_WORKBOOK_BYTES: u64 = 16 * 1024 * 1024;
const MAX_UNPACKED_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Serialize)]
pub(crate) struct SpreadsheetPreview {
    sheets: Vec<String>,
    rows: Vec<Vec<String>>,
    limited: bool,
}

pub(crate) fn preview(root: &str, relative_path: &str, sheet: usize) -> Result<SpreadsheetPreview> {
    let path = crate::workspace_files::resolve_path(root, relative_path)?;
    ensure!(
        path.is_file()
            && path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("xlsx")),
        "请选择工作区中的 .xlsx 文件"
    );
    let file = File::open(path)?;
    ensure!(
        file.metadata()?.len() <= MAX_WORKBOOK_BYTES,
        "工作簿过大，请使用系统应用打开"
    );
    let mut archive = zip::ZipArchive::new(file).context("无法读取 Excel 文件")?;
    let mut bytes = 0u64;
    for index in 0..archive.len() {
        bytes = bytes.saturating_add(archive.by_index_raw(index)?.size());
        ensure!(
            bytes <= MAX_UNPACKED_BYTES,
            "工作簿过大，请使用系统应用打开"
        );
    }
    let mut file = archive.into_inner();
    file.rewind()?;
    let mut workbook = Xlsx::new(BufReader::new(file)).context("无法读取 Excel 文件")?;
    let sheets = workbook.sheet_names();
    let name = sheets.get(sheet).context("找不到这个工作表")?;
    let mut cells = workbook
        .worksheet_cells_reader(name)
        .context("无法读取工作表")?;
    let mut rows = vec![vec![String::new(); MAX_COLUMNS]; MAX_ROWS];
    let mut height = 0;
    let mut width = 0;
    let mut limited = false;
    while let Some(cell) = cells.next_cell().context("无法读取工作表单元格")? {
        let (row, col) = cell.get_position();
        let (row, col) = (row as usize, col as usize);
        if row >= MAX_ROWS {
            limited = true;
            break;
        }
        if col >= MAX_COLUMNS {
            limited = true;
            continue;
        }
        let value = Data::from(cell.get_value().clone()).to_string();
        rows[row][col] = if let Some((end, _)) = value.char_indices().nth(MAX_CELL_CHARS) {
            limited = true;
            format!("{}…", &value[..end])
        } else {
            value
        };
        height = height.max(row + 1);
        width = width.max(col + 1);
    }
    rows.truncate(height);
    for row in &mut rows {
        row.truncate(width);
    }
    Ok(SpreadsheetPreview {
        sheets,
        rows,
        limited,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn streams_worksheet_values_and_rejects_paths_outside_the_workspace() {
        let root = std::env::temp_dir().join(format!("crewvela-xlsx-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let mut zip = zip::ZipWriter::new(File::create(root.join("报价.xlsx")).unwrap());
        let workbook = r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="报价" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
        let relations = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#;
        let sheet = r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:C101"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>产品</t></is></c><c r="C1"><v>42</v></c></row><row r="101"><c r="A101"><v>1</v></c></row></sheetData></worksheet>"#;
        for (path, xml) in [
            ("xl/workbook.xml", workbook),
            ("xl/_rels/workbook.xml.rels", relations),
            ("xl/worksheets/sheet1.xml", sheet),
        ] {
            zip.start_file(path, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(xml.as_bytes()).unwrap();
        }
        drop(zip.finish().unwrap());
        let base = root.to_str().unwrap();
        let first = preview(base, "报价.xlsx", 0).unwrap();
        assert_eq!(first.sheets, ["报价"]);
        assert_eq!(first.rows, [vec!["产品", "", "42"]]);
        assert!(first.limited);
        assert!(preview(base, "报价.xlsx", 1).is_err());
        assert!(preview(base, "../报价.xlsx", 0).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
