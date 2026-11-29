/** Safety cap so a huge file is not read into memory. This is not a measured speed. */
export const MAX_DOCUMENT_BYTES = 80 * 1024 * 1024;
