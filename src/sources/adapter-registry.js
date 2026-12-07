export function createAdapterRegistry(adapters) {
  return {
    getAdapter(sourceUrl) {
      return adapters.find((adapter) => adapter.supports(sourceUrl)) ?? null;
    },
    getCatalogAdapter(bookUrl) {
      return adapters.find((adapter) => adapter.supportsCatalog(bookUrl)) ?? null;
    },
    getMetadataAdapter(bookUrl) {
      return adapters.find((adapter) => adapter.supportsMetadata?.(bookUrl)) ?? null;
    }
  };
}
