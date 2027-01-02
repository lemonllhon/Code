import type { IWorktreeService } from "../contract.js";
import { worktreeRequests as schemas } from "../domain/requests.js";
import {
  worktreeIntegrationPreflightSchema,
  worktreeManagementSettingsSchema,
  worktreeCreateRequestSchema,
  worktreeAttachRequestSchema,
  worktreeResolvePreparationSchema,
} from "@lcode/shared";

export function validateWorktreeRequests(service: IWorktreeService): IWorktreeService {
  return {
    getExecutionBinding: (scope) => service.getExecutionBinding(schemas.list.parse(scope)),
    resolvePreparation: (params) =>
      service.resolvePreparation(worktreeResolvePreparationSchema.parse(params)),
    resumePreparation: (params) =>
      service.resumePreparation(schemas.resumePreparation.parse(params)),
    getManagementSettings: (scope) =>
      service.getManagementSettings(scope ? schemas.list.parse(scope) : undefined),
    updateManagementSettings: async (patch, scope) =>
      service.updateManagementSettings(
        worktreeManagementSettingsSchema.partial().parse(patch),
        scope ? schemas.list.parse(scope) : undefined,
      ),
    getCreationOptions: (scope) => service.getCreationOptions(schemas.list.parse(scope)),
    createWorkspace: async (params) =>
      service.createWorkspace(worktreeCreateRequestSchema.parse(params)),
    attachWorkspace: async (params) =>
      service.attachWorkspace(worktreeAttachRequestSchema.parse(params)),
    detachMissingWorkspace: async (params) =>
      service.detachMissingWorkspace(schemas.detachMissingWorkspace.parse(params)),
    setProtection: async (params) => service.setProtection(schemas.protection.parse(params)),
    previewCleanup: async (params) => service.previewCleanup(schemas.cleanup.parse(params)),
    rename: async (params) => service.rename(schemas.rename.parse(params)),
    cleanup: async (params) => service.cleanup(params ? schemas.cleanup.parse(params) : undefined),
    async getCapabilities(params) {
      return service.getCapabilities(schemas.getCapabilities.parse(params));
    },
    async prepare(params) {
      return service.prepare(schemas.prepare.parse(params));
    },
    async getBinding(params) {
      return service.getBinding(schemas.getBinding.parse(params));
    },
    async list(params) {
      return service.list(schemas.list.parse(params));
    },
    async integrate(params) {
      return service.integrate(schemas.integrate.parse(params));
    },
    async getIntegrationPreflight(params) {
      return worktreeIntegrationPreflightSchema.parse(
        await service.getIntegrationPreflight(schemas.getIntegrationPreflight.parse(params)),
      );
    },
    async continueIntegration(params) {
      return service.continueIntegration(schemas.continueIntegration.parse(params));
    },
    async getIntegration(params) {
      return service.getIntegration(schemas.getIntegration.parse(params));
    },
    async publishIntegration(params) {
      return service.publishIntegration(schemas.publishIntegration.parse(params));
    },
    async archive(params) {
      return service.archive(schemas.archive.parse(params));
    },
    async restore(params) {
      return service.restore(schemas.restore.parse(params));
    },
    async acquireCheckout(params) {
      return service.acquireCheckout(schemas.acquireCheckout.parse(params));
    },
    async releaseCheckout(params) {
      return service.releaseCheckout(schemas.releaseCheckout.parse(params));
    },
  };
}
