/** Model and document text. React escapes it, so markup in the string stays text. */
export function SafeText({ text }: { text: string }) {
  return <>{text}</>;
}
