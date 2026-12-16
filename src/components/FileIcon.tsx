import React from "react";
import {
  Archive,
  BookOpen,
  Braces,
  Database,
  File,
  FileAudio,
  FileCode2,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  Presentation,
  Terminal,
} from "lucide-react";

interface FileIconProps {
  ext?: string;
  isDir?: boolean;
  isOpen?: boolean;
  isTerminal?: boolean;
  size?: number;
  className?: string;
}

const CODE_COLORS: Record<string, string> = {
  py: "#3776AB",
  ipynb: "#E06C28",
  ts: "#3178C6",
  tsx: "#3178C6",
  js: "#C9A115",
  jsx: "#C9A115",
  rs: "#CE422B",
  c: "#5C6BC0",
  cpp: "#5C6BC0",
  cc: "#5C6BC0",
  h: "#7E57C2",
  hpp: "#7E57C2",
  tex: "#1F8A70",
  bib: "#1F8A70",
  md: "#007ACC",
  json: "#B8860B",
  jsonl: "#B8860B",
  yaml: "#CB4B16",
  yml: "#CB4B16",
  toml: "#9C4221",
  html: "#D9534F",
  css: "#2965F1",
  sql: "#008080",
  sh: "#4EAA25",
  ps1: "#0178D4",
  pdf: "#D13438",
  docx: "#2B579A",
  xlsx: "#217346",
  xls: "#217346",
  csv: "#217346",
  tsv: "#217346",
  pptx: "#D24726",
  zip: "#8D6E63",
};

export const FileIcon: React.FC<FileIconProps> = ({
  ext = "",
  isDir = false,
  isOpen = false,
  isTerminal = false,
  size = 15,
  className,
}) => {
  const props = { size, strokeWidth: 1.6, className, style: { flexShrink: 0 } as React.CSSProperties };

  if (isTerminal) {
    return <Terminal {...props} style={{ ...props.style, color: "var(--accent)" }} />;
  }

  if (isDir) {
    const FolderIcon = isOpen ? FolderOpen : Folder;
    return <FolderIcon {...props} style={{ ...props.style, color: "var(--icon-folder)" }} />;
  }

  const e = ext.toLowerCase().replace(/^\./, "");
  const color = CODE_COLORS[e] ?? "var(--text-muted)";
  const iconStyle = { ...props.style, color };

  if (e === "ipynb") return <BookOpen {...props} style={iconStyle} />;
  if (e === "pdf" || e === "docx" || e === "md" || e === "txt" || e === "log" || e === "tex" || e === "bib") {
    return <FileText {...props} style={iconStyle} />;
  }
  if (["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico"].includes(e)) {
    return <FileImage {...props} style={{ ...props.style, color: "#0F9D58" }} />;
  }
  if (["mp4", "webm", "mkv", "mov"].includes(e)) {
    return <FileVideo {...props} style={{ ...props.style, color: "#8E44AD" }} />;
  }
  if (["mp3", "wav", "ogg", "flac", "m4a"].includes(e)) {
    return <FileAudio {...props} style={{ ...props.style, color: "#D97706" }} />;
  }
  if (["xlsx", "xls", "csv", "tsv"].includes(e)) {
    return <FileSpreadsheet {...props} style={iconStyle} />;
  }
  if (e === "pptx" || e === "ppt") {
    return <Presentation {...props} style={iconStyle} />;
  }
  if (["zip", "tar", "gz", "7z", "rar"].includes(e)) {
    return <Archive {...props} style={iconStyle} />;
  }
  if (["json", "jsonl"].includes(e)) {
    return <FileJson {...props} style={iconStyle} />;
  }
  if (["yaml", "yml", "toml", "ini", "env", "xml"].includes(e)) {
    return <Braces {...props} style={iconStyle} />;
  }
  if (["db", "sqlite", "sql", "pt", "pth", "onnx", "safetensors", "npy", "npz"].includes(e)) {
    return <Database {...props} style={iconStyle} />;
  }
  if (["py", "js", "jsx", "ts", "tsx", "c", "cpp", "cc", "h", "hpp", "rs", "hs", "html", "css", "sh", "ps1", "bat"].includes(e)) {
    return <FileCode2 {...props} style={iconStyle} />;
  }

  return <File {...props} style={iconStyle} />;
};
