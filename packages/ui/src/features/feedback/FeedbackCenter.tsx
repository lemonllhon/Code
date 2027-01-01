import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { Tabs, TabsContent } from "@/components/ui/tabs.js";
import { Button } from "@/components/ui/button.js";
import { useFeedbackStore } from "./feedbackStore.js";
import { useFeedbackUnreadSync } from "./useFeedbackUnreadSync.js";
import { getFeedbackSubmissionJob } from "./feedbackSubmissionJob.js";
import { FeedbackSubmitForm } from "./FeedbackSubmitForm.js";
import { TicketsView } from "./TicketsView.js";
import { FeedbackBackgroundUploadIndicator } from "./FeedbackBackgroundUploadIndicator.js";
import { ArrowLeftIcon, XIcon } from "lucide-react";
import type { IFeedbackService } from "@lcode/services";
import type { IPlatformService } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { memo } from "react";

export const FeedbackCenter = memo(function FeedbackCenterComponent({
  feedbackService,
  platform,
}: {
  feedbackService?: IFeedbackService;
  platform: IPlatformService;
}) {
  const open = useFeedbackStore((state) => state.open);
  const tab = useFeedbackStore((state) => state.tab);
  const newDraft = useFeedbackStore((state) => state.submitDraft);
  const submissionJobId = useFeedbackStore((state) => state.submissionJobId);
  // 只恢复用户点选的后台任务，标题和表单共用该任务的快照。
  const selectedJob = submissionJobId ? getFeedbackSubmissionJob(submissionJobId) : null;
  const submitDraft = selectedJob?.formDraft ?? newDraft;
  const suggestion = submitDraft?.type === "feature";
  const setTab = useFeedbackStore((state) => state.setTab);
  const close = useFeedbackStore((state) => state.close);
  const openTickets = useFeedbackStore((state) => state.openTickets);
  useFeedbackUnreadSync(feedbackService);
  const { intl } = useLCodeIntl();
  const titleId =
    tab === "tickets"
      ? "feedback.center.ticketsTitle"
      : suggestion
        ? "feedback.suggestion.title"
        : "feedback.center.submitTitle";

  if (!feedbackService) return null;

  return (
    <>
      <FeedbackBackgroundUploadIndicator feedbackDialogOpen={open} />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="grid h-[min(38rem,calc(100vh-2rem))] w-[min(34rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-2xl border border-popover-border bg-popover p-0 text-foreground shadow-md backdrop-blur-2xl max-sm:h-[calc(100vh-1rem)] max-sm:w-[calc(100vw-1rem)]"
        >
          <DialogHeader className="flex-row items-center justify-between gap-2 p-6 pb-0">
            <div className="flex min-w-0 items-center gap-2">
              {tab === "tickets" ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-md"
                  className="shrink-0 rounded-lg text-foreground-subtle hover:text-foreground"
                  aria-label={intl.formatMessage({ id: "feedback.center.backToSubmit" })}
                  data-feedback-back-to-submit="true"
                  onClick={() => setTab("submit")}
                >
                  <ArrowLeftIcon className="size-4" />
                </Button>
              ) : null}
              <DialogTitle className="min-w-0 truncate text-ui-lg font-medium text-foreground">
                {intl.formatMessage({ id: titleId })}
              </DialogTitle>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              className="shrink-0 rounded-xl"
              aria-label={intl.formatMessage({ id: "common.close" })}
              onClick={close}
            >
              <XIcon className="size-4" />
            </Button>
          </DialogHeader>
          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as typeof tab)}
            className="flex min-h-0 flex-1 flex-col gap-0"
          >
            {/* 查看列表时卸载表单会丢失未提交的建议和截图。只在当前新建建议弹窗内保留编辑器。 */}
            <TabsContent
              value="submit"
              forceMount={suggestion && !selectedJob ? true : undefined}
              className="min-h-0 flex-1 overflow-hidden outline-none data-[state=inactive]:hidden"
            >
              <FeedbackSubmitForm
                key={submissionJobId ?? submitDraft?.type ?? "new-feedback"}
                feedbackService={feedbackService}
                platform={platform}
                initialDraft={submitDraft}
                initialJob={selectedJob}
                onSubmitted={(ticketId) => openTickets(ticketId)}
                onViewTickets={() => setTab("tickets")}
                onCancel={close}
              />
            </TabsContent>

            <TabsContent
              value="tickets"
              className="flex min-h-0 flex-1 flex-col overflow-hidden outline-none"
            >
              <TicketsView
                feedbackService={feedbackService}
                platform={platform}
                onCreateNew={() => setTab("submit")}
              />
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>
    </>
  );
});
