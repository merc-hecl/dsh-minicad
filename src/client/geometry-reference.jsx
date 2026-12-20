import React from "react";
import { ReferenceChip } from "@deepseek-ai/dsh-client-ui-primitives";
import {
  nextGeometryAnnotation,
  serializeGeometryAnnotation,
} from "../shared/geometry-annotations.js";

const sourceName = "minicad-geometry";

function caption(item) {
  const geometry = item.geometry;
  const diameter = geometry?.radius != null && ["cylinder", "circle"].includes(geometry.type)
    ? "Ø" + +(geometry.radius * 2).toFixed(4) + " mm" : null;
  return [geometry?.partName ?? geometry?.entityName, diameter, item.label, "v" + item.expectedRevision].filter(Boolean).join(" · ");
}

function GeometryReference({ node }) {
  const item = node.data;
  return (
    <span>
      <ReferenceChip
        label={caption(item)}
        title={`${item.modelFile}\n${item.reference ?? item.objectId}`}
      />
      {item.note && <span> — {item.note}</span>}
    </span>
  );
}

export function registerGeometryReferences(ctx, request) {
  ctx.effect(
    () =>
      ctx.inputTriggers.registerSource({
        name: sourceName,
        trigger: "@",
        candidates: async () => [],
        codec: {
          clipboardText: (ref) => serializeGeometryAnnotation(JSON.parse(ref)),
          serialize: async (ref, signal) => {
            try {
              return serializeGeometryAnnotation(
                await request("geometry_annotation", JSON.parse(ref), signal),
              );
            } catch (error) {
              if (error.uiKey)
                error.message = ctx.locale.bind("minicad")(error.uiKey);
              throw error;
            }
          },
        },
      }),
    "minicad: geometry reference codec",
  );
  ctx.uiConversation.userText.register({
    id: sourceName,
    order: 20,
    match: nextGeometryAnnotation,
  });
  ctx.slots.inject("conversation.user.text.node", () =>
    ctx.slots.register(
      { name: "conversation.user.text.node", key: sourceName, priority: 100 },
      GeometryReference,
    ),
  );

  return (sessionId, annotations) => {
    const shell = ctx.conversation.input.shell(sessionId);
    for (const annotation of annotations) {
      const span = shell.actions.captureInsertion();
      const inserted = shell.insertReference(
        { source: sourceName, ref: JSON.stringify(annotation),
          label: (annotation.geometry ? caption(annotation) : annotation.label) + (annotation.note ? " — " + annotation.note : ""),
          clipboardText: serializeGeometryAnnotation(annotation) },
        { ...span, start: span.end },
      );
      if (!inserted) return false;
    }
    shell.actions.persistDraft();
    return true;
  };
}
