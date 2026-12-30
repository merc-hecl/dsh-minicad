import React, { useState } from "react";
import { Button, CodeBlock, DisclosureRow, Input, Modal, StateDot } from "@deepseek-ai/dsh-client-ui-primitives";

export function ErrorDetails({ detail, t }) {
  const [expanded, setExpanded] = useState(false);
  if (!detail) return null;
  return (
    <DisclosureRow
      title={t("details")}
      open={expanded}
      expandable
      expandOnRowClick
      onToggle={() => setExpanded((current) => !current)}
    >
      <CodeBlock code={typeof detail === "string" ? detail : t("localizedErrorDetail", detail)} showHeader={false} />
    </DisclosureRow>
  );
}

export function WorkbenchDialog({ busy, error, onClose, t, children, className = "", ...props }) {
  return (
    <Modal
      {...props}
      open
      closeLabel={t("close")}
      onClose={() => {
        if (!busy) onClose();
      }}
      className={`mc-dialog ${className}`}
      contentClassName="mc-dialog-content"
    >
      {error && (
        <div role="alert" className="mc-dialog-error">
          <p>{t(error.key)}</p>
          {error.detail && <ErrorDetails detail={error.detail} t={t} />}
        </div>
      )}
      {children}
    </Modal>
  );
}

export function RenameDesignDialog({ title, busy, error, onClose, onSave, t }) {
  const [value, setValue] = useState(title);
  const disabled = busy || !value.trim();
  return (
    <WorkbenchDialog title={t("renameDesign")} busy={busy} error={error} onClose={onClose} t={t}
      footer={<>
        <Button variant="outline" disabled={busy} onClick={onClose}>{t("cancel")}</Button>
        <Button variant="primary" disabled={disabled} icon={busy ? <StateDot state="ongoing" /> : undefined}
          onClick={() => onSave(value)}>{t(busy ? "working" : "rename")}</Button>
      </>}>
      <label className="mc-name-field" htmlFor="mc-design-name">
        <span>{t("name")}</span>
        <Input id="mc-design-name" data-modal-autofocus disabled={busy} value={value}
          onChange={event => setValue(event.target.value)}
          onKeyDown={event => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            if (!disabled) onSave(value);
          }} />
      </label>
    </WorkbenchDialog>
  );
}
