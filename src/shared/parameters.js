import { localizedError } from "./errors.js";

const identifier = /^[\p{L}_][\p{L}\p{N}_]*$/u;

export function values(input, parameters = {}) {
  if (Array.isArray(input)) return input.map((v) => values(v, parameters));
  if (input && typeof input === "object") {
    if (
      Object.keys(input).length === 1 &&
      typeof input.parameter === "string"
    ) {
      if (!Object.hasOwn(parameters, input.parameter))
        throw Object.assign(localizedError("参数不存在", "missing parameter", `: ${input.parameter}`), { code: "PARAMETER_MISSING" });
      return parameters[input.parameter];
    }
    return Object.fromEntries(
      Object.entries(input).map(([k, v]) => [k, values(v, parameters)]),
    );
  }
  return input;
}

const expressionTokens = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[\p{L}_][\p{L}\p{N}_]*|[^\s]/gu;

export function renameParameters(expression, names) {
  return expression.replace(expressionTokens, token => names.get(token) ?? token);
}

function evaluate(expression, resolve) {
  const tokens = expression.match(expressionTokens);
  let index = 0;
  const invalid = () => {
    throw Object.assign(localizedError("参数表达式无效", "Invalid parameter expression", ": " + expression),
      { code: "INVALID_EXPRESSION" });
  };
  function operand() {
    const token = tokens?.[index++];
    if (!token) invalid();
    if (token === "-") return -operand();
    if (token === "+") return operand();
    if (token === "(") {
      const number = sum();
      if (tokens[index++] !== ")") invalid();
      return number;
    }
    if (identifier.test(token)) return resolve(token);
    if (!Number.isFinite(Number(token))) invalid();
    return Number(token);
  }
  function product() {
    let value = operand();
    while (tokens[index] === "*" || tokens[index] === "/") {
      const operator = tokens[index++], right = operand();
      value = operator === "*" ? value * right : value / right;
      if (!Number.isFinite(value)) invalid();
    }
    return value;
  }
  function sum() {
    let value = product();
    while (tokens[index] === "+" || tokens[index] === "-") {
      const operator = tokens[index++], right = product();
      value = operator === "+" ? value + right : value - right;
    }
    return value;
  }
  const number = sum();
  if (index !== tokens.length || !Number.isFinite(number)) invalid();
  return number;
}

export function resolveParameters(parameters) {
  const resolved = new Map(), active = new Set();
  function resolve(id) {
    if (resolved.has(id)) return resolved.get(id).value;
    if (!parameters.has(id))
      throw Object.assign(localizedError("参数不存在", "Missing parameter", ": " + id),
        { code: "PARAMETER_MISSING", details: { path: [...active, id] } });
    if (active.has(id)) {
      const path = [...active, id];
      throw Object.assign(localizedError("参数循环依赖", "Circular parameter dependency", ": " + path.join(" → ")),
        { code: "PARAMETER_CYCLE", details: { path } });
    }
    if (!identifier.test(id))
      throw localizedError("参数名须以字母或下划线开头，仅使用字母、数字和下划线", "Use a letter or underscore followed by letters, numbers or underscores", ": " + id);
    active.add(id);
    const definition = parameters.get(id), dependencies = new Set();
    let value;
    try {
      value = typeof definition === "number" ? definition : evaluate(definition.expression, key => {
        dependencies.add(key);
        return resolve(key);
      });
    } catch (error) {
      if (!error.details) error.details = { path: [...active] };
      throw error;
    }
    active.delete(id);
    resolved.set(id, { id, definition, value, dependencies: [...dependencies] });
    return value;
  }
  return [...parameters.keys()].map(id => {
    resolve(id);
    return resolved.get(id);
  });
}
