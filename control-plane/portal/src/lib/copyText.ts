export async function copyTextToClipboard(text: string): Promise<void> {
  const value = String(text ?? "");
  if (!value) throw new Error("nothing to copy");

  if (canUseClipboardApi()) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Clipboard API is present but often rejects: missing user activation,
      // Permissions-Policy, unfocused document, or a large payload.
    }
  }

  copyTextWithExecCommand(value);
}

function canUseClipboardApi() {
  return Boolean(
    typeof window !== "undefined" &&
      window.isSecureContext &&
      typeof navigator !== "undefined" &&
      navigator.clipboard?.writeText,
  );
}

function copyTextWithExecCommand(text: string): void {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.setAttribute("aria-hidden", "true");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "0";
  textarea.style.width = "1px";
  textarea.style.height = "1px";
  textarea.style.padding = "0";
  textarea.style.border = "none";
  textarea.style.outline = "none";
  textarea.style.boxShadow = "none";
  textarea.style.background = "transparent";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);

  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);

  let ok = false;
  try {
    ok = document.execCommand("copy");
  } finally {
    textarea.remove();
  }

  if (!ok) throw new Error("copy command failed");
}
