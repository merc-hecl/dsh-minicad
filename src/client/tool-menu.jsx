import React, { useState } from "react";
import { Button, IconCheckOutlineRegular, IconEllipsisOutlineRegular, Menu } from "@deepseek-ai/dsh-client-ui-primitives";

export function ToolMenu({ label, icon: Icon = IconEllipsisOutlineRegular, actions, active, className, children }) {
  const [open, setOpen] = useState(false);
  const items = actions.filter(Boolean);
  const choices = items.flatMap(item => item.submenu ?? [item]);
  const menuItem = ({ id, label, disabled, submenu }) => ({
    id, label, disabled,
    submenu: submenu?.map(item => ({ id: item.id, label: item.label, disabled: item.disabled,
      icon: item.selected ? <IconCheckOutlineRegular size={16} /> : undefined })),
  });
  return <Menu portal dense autoFocus align="end" className="mc-inspection-model-menu" open={open}
    onClose={() => setOpen(false)} items={items.map(menuItem)}
    selectedIds={items.filter(item => item.selected).map(item => item.id)}
    anchor={<Button className={className} variant="ghost" size="sm" title={label} aria-label={label}
      aria-haspopup="menu" aria-expanded={open} aria-pressed={active || open} icon={<Icon size={16} />}
      onClick={() => setOpen(!open)}>{children}</Button>}
    onSelect={id => {
      setOpen(false);
      const item = choices.find(entry => entry.id === id);
      if (item && !item.disabled) item.run();
    }} />;
}
