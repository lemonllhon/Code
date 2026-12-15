export const yamlRequiredFiles: string[];
export const xmlRequiredFiles: string[];
export function stageConfigServers(root: string): Promise<
  Array<{
    id: "yaml" | "xml";
    version: string;
    source: string;
    license: string;
    sha256: string;
  }>
>;
