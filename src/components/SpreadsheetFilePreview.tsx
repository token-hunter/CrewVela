import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

interface SheetPreview {
  sheets: string[];
  rows: string[][];
  limited: boolean;
}

export function SpreadsheetFilePreview({ root, path, delimited }: { root: string; path: string; delimited: boolean }) {
  const [sheet, setSheet] = useState(0);
  const [preview, setPreview] = useState<SheetPreview>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    void invoke<SheetPreview>("workspace_spreadsheet_preview", { root, path, sheet }).then(result => {
      if (active) { setPreview(result); setLoading(false); }
    }, reason => {
      if (active) { setError(String(reason)); setLoading(false); }
    });
    return () => { active = false; };
  }, [root, path, sheet]);

  return <section className="file-preview-spreadsheet" aria-label="电子表格预览">
    {preview && !delimited && <label>
      <span>工作表</span>
      <select value={sheet} disabled={loading} onChange={event => {
        setLoading(true);
        setError("");
        setSheet(Number(event.currentTarget.value));
      }}>{preview.sheets.map((name, index) => <option key={index} value={index}>{name}</option>)}</select>
    </label>}
    {loading ? <p role="status">正在读取表格…</p> : error ? <p role="alert">{error}</p>
      : preview?.rows.length ? <>
        <div className="file-preview-sheet-grid">
          <table aria-label={preview.sheets[sheet]}>
            <thead><tr><th scope="col" aria-label="行号" />{preview.rows[0].map((_, index) =>
              <th key={index} scope="col">{String.fromCharCode(65 + index)}</th>)}</tr></thead>
            <tbody>{preview.rows.map((row, index) => <tr key={index}>
              <th scope="row">{index + 1}</th>
              {row.map((cell, column) => <td key={column} title={cell || undefined}>{cell}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
        {preview.limited && <p>仅显示部分单元格，可用系统应用查看完整文件。</p>}
      </> : <p>表格没有可显示的单元格。</p>}
  </section>;
}
