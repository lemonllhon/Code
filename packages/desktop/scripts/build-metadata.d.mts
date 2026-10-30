/** 构建元数据由 build-metadata.mjs 生成和读取，配置仅消费此接口。 */
export interface BuildMetadata {
  appVersion: string;
  buildCommitId: string;
  buildTime: string;
  electronBuilderVersion: string;
}

export function collectBuildMetadata(): BuildMetadata;
export function readBuildMetadata(): BuildMetadata | null;
export function getBuildMetadata(): BuildMetadata;
export function writeBuildMetadata(): BuildMetadata;
export function getBuildMetadataPath(): string;
