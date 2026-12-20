import { intersectLimits, validDimension } from "../shared/dimensions.js";

export function inputBounds(field) {
  const integer = field.integer || field.type === "integer";
  const lower = Math.max(field.min ?? -Infinity, field.exclusiveMin ?? -Infinity);
  const upper = Math.min(field.max ?? Infinity, field.exclusiveMax ?? Infinity);
  const min = !integer ? lower : lower === field.exclusiveMin ? Math.floor(lower) + 1 : Math.ceil(lower);
  const max = !integer ? upper : upper === field.exclusiveMax ? Math.ceil(upper) - 1 : Math.floor(upper);
  return { min: Number.isFinite(min) ? min : undefined, max: Number.isFinite(max) ? max : undefined };
}

export function sliderBounds(field) {
  const limits = { ...field };
  if (field.slider) intersectLimits(limits, field.slider);
  return inputBounds(limits);
}

export function stepValue(value, field, ticks) {
  if (!ticks) return value;
  const { step, exclusiveMin, exclusiveMax, nonzero } = field;
  const { min, max } = inputBounds(field);
  const round = n => Number(n.toPrecision(12));
  const at = n => round(value + n * step);
  let next = at(ticks);
  if (next <= exclusiveMin) next = at(1 - Math.ceil(round((value - exclusiveMin) / step)));
  if (next >= exclusiveMax) next = at(Math.ceil(round((exclusiveMax - value) / step)) - 1);
  if (next === 0 && nonzero) next = Math.sign(ticks) * step;
  next = Math.max(min ?? -Infinity, Math.min(max ?? Infinity, next));
  return validDimension(field, next) ? next : value;
}
