// Observed in the test export. Keep internal names independent of platform keys.
export function withNativeOpening(platform) {
  const out = { ...platform };
  if (Object.hasOwn(out, 'opening_statement')) {
    out.open_st = out.opening_statement;
    delete out.opening_statement;
  }
  return out;
}
