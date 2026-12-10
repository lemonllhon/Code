import type { ISidebarOrganizationService } from "@lcode/services";
import {
  sidebarOrganizationReceiptSchema,
  type SidebarOrganizationRequest,
  type SidebarOrganizationResult,
} from "@lcode/shared";

export class SidebarOrganizationReceiptMissingError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

export async function submitSidebarOrganization(
  service: Pick<ISidebarOrganizationService, "apply" | "getOperationReceipt">,
  request: SidebarOrganizationRequest,
): Promise<SidebarOrganizationResult> {
  try {
    return await service.apply(request);
  } catch {
    // 提交可能已落盘但 ACK 丢失。只重发完全相同的 operationId 和参数，由 owner 去重；不能重新创建分区。
    try {
      return await service.apply(request);
    } catch (error) {
      // 两次回执都丢失时，revision 已变化可能是本次保存造成的。用持久化操作记录确认，避免误判为其它窗口修改。
      const receipt = sidebarOrganizationReceiptSchema
        .nullable()
        .parse(await service.getOperationReceipt(request));
      if (receipt) return { status: "applied", ...receipt };
      throw new SidebarOrganizationReceiptMissingError(error);
    }
  }
}
