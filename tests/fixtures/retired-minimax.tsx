import { useState } from "react";
import { createRoot } from "react-dom/client";
import { RuntimeManagementDialog } from "../../src/components/RuntimeManagementDialog";
import "../../src/styles.css";

function Fixture() {
  const [open, setOpen] = useState(true);
  return open
    ? <RuntimeManagementDialog order={["claude_code", "codex", "minimax_code", "oh_my_pi"]} onReorder={() => {}} onClose={() => setOpen(false)} />
    : <button type="button" onClick={() => setOpen(true)}>运行时管理</button>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
