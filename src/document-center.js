/**
 * Center the engine's already-scaled page viewport, including its selection
 * overlays. CSS uses its real painted width, so zoom/layout/window changes and
 * speculative table editors share the same geometry without extra transforms.
 */
export function attachDocumentCenter(viewport, documents) {
  if (!viewport?.contains(documents)) throw new TypeError('Document host must belong to its scroll viewport');
  const className = 'officelab-centered-documents';
  const alreadyAttached = documents.classList.contains(className);
  documents.classList.add(className);
  return () => { if (!alreadyAttached) documents.classList.remove(className); };
}
