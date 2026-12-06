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
    ensure!(path.is_file(), "请选择工作区中的表格文件");
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if let Some(delimiter) = match extension.as_str() {
        "csv" => Some(b','),
        "tsv" => Some(b'\t'),
        _ => None,
    } {
        ensure!(sheet == 0, "找不到这个工作表");
        let text = crate::workspace_files::read_text(root, relative_path)?;
        let name = path
            .file_name()
            .context("无法识别文件名")?
            .to_string_lossy()
            .into_owned();
        return preview_delimited(&text, delimiter, name);
    }
    ensure!(extension == "xlsx", "请选择 .xlsx、.csv 或 .tsv 文件");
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
        rows[row][col] = limit_cell(value, &mut limited);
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

fn limit_cell(value: String, limited: &mut bool) -> String {
    let Some((end, _)) = value.char_indices().nth(MAX_CELL_CHARS) else {
        return value;
    };
    *limited = true;
    format!("{}…", &value[..end])
}

fn preview_delimited(text: &str, delimiter: u8, name: String) -> Result<SpreadsheetPreview> {
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(text.as_bytes());
    let mut rows = Vec::new();
    let mut width = 0;
    let mut limited = false;
    let mut record = csv::StringRecord::new();
    while reader
        .read_record(&mut record)
        .context("无法读取表格内容")?
    {
        if rows.len() == MAX_ROWS {
            limited = true;
            break;
        }
        let columns = record.len().min(MAX_COLUMNS);
        limited |= columns < record.len();
        width = width.max(columns);
        rows.push(
            record
                .iter()
                .take(columns)
                .map(|value| limit_cell(value.to_owned(), &mut limited))
                .collect::<Vec<_>>(),
        );
    }
    for row in &mut rows {
        row.resize(width, String::new());
    }
    Ok(SpreadsheetPreview {
        sheets: vec![name],
        rows,
        limited,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn previews_csv_and_tsv_with_quoted_cells_and_uneven_rows() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().to_str().unwrap();
        std::fs::write(
            root.path().join("报价.CSV"),
            "\u{feff}名称,说明,数值\r\n\"一,二\",\"他说\"\"好\"\"\n继续\",001\r\n末行,\r\n",
        )
        .unwrap();
        std::fs::write(root.path().join("结果.tsv"), "名称\t数值\n测试\t0\n").unwrap();
        let csv = preview(path, "报价.CSV", 0).unwrap();
        assert_eq!(csv.sheets, ["报价.CSV"]);
        assert_eq!(
            csv.rows,
            [
                ["名称", "说明", "数值"],
                ["一,二", "他说\"好\"\n继续", "001"],
                ["末行", "", ""],
            ]
        );
        assert!(!csv.limited);
        let tsv = preview(path, "结果.tsv", 0).unwrap();
        assert_eq!(tsv.rows, [["名称", "数值"], ["测试", "0"]]);
        assert!(preview(path, "结果.tsv", 1).is_err());
    }

    #[test]
    fn delimited_previews_limit_rows_columns_and_cell_characters() {
        let line = vec!["数".repeat(MAX_CELL_CHARS + 1); MAX_COLUMNS + 1].join(",");
        let text = format!("{line}\n{}", "x\n".repeat(MAX_ROWS));
        let result = preview_delimited(&text, b',', "sample.csv".into()).unwrap();
        assert!(result.limited);
        assert_eq!(result.rows.len(), MAX_ROWS);
        assert_eq!(result.rows[0].len(), MAX_COLUMNS);
        assert_eq!(
            result.rows[0][0],
            format!("{}…", "数".repeat(MAX_CELL_CHARS))
        );
    }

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
