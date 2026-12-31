use super::{ControlAckStatus, MinimalShellState, ModelOption, ModelSelectionRef};
use std::collections::HashSet;

const VISIBLE_ROWS: usize = 6;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct PendingModelChange {
    request_id: String,
    previous: Option<ModelSelectionRef>,
    label: Option<String>,
}

impl MinimalShellState {
    pub(super) fn begin_model_change(&mut self, id: &str) {
        // 预览选择不能替代 Host 真值。连续点选沿用上次确认值，迟到回执不回滚当前选择。
        if let Some(pending) = &mut self.pending_model_change {
            pending.request_id = id.to_owned();
        } else {
            self.pending_model_change = Some(PendingModelChange {
                request_id: id.to_owned(),
                previous: self.selected_model.clone(),
                label: self.model_display_name.clone(),
            });
        }
    }

    pub(super) fn accept_model_ack(&mut self, id: &str, status: ControlAckStatus) {
        let Some(saved) = self
            .pending_model_change
            .take_if(|pending| pending.request_id == id)
        else {
            return;
        };
        if !matches!(
            status,
            ControlAckStatus::Accepted | ControlAckStatus::Duplicate
        ) {
            self.selected_model = saved.previous;
            self.model_display_name = saved.label;
            self.last_status_notice = Some(if self.is_zh() {
                "模型切换未确认，请检查供应商配置".into()
            } else {
                "Could not confirm the model change. Check provider settings.".into()
            });
        }
    }

    pub(super) fn clear_model_catalog(&mut self) {
        self.pending_model_change = None;
        self.model_catalog_revision = None;
        self.model_staging = None;
        self.model_options.clear();
        self.model_provider_filter = None;
        self.model_vision_only = false;
        self.model_picker_open = false;
        self.model_picker_scroll = 0;
        self.selected_model = None;
        self.model_display_name = None;
        self.default_model_display_name = None;
    }

    pub(super) fn begin_model_catalog(
        &mut self,
        revision: u64,
        inline: Option<Vec<ModelOption>>,
    ) -> bool {
        if self
            .model_catalog_revision
            .is_some_and(|last| revision <= last)
        {
            return false;
        }
        self.pending_model_change = None;
        self.model_catalog_revision = Some(revision);
        // 旧版会省略目录，新版则可能在摘要后分片；保留上次完整结果直到最后一片通过校验。
        self.model_staging = None;
        if let Some(options) = inline {
            self.replace_model_catalog(options);
        } else {
            self.model_staging = Some(Vec::new());
        }
        true
    }

    pub(super) fn accept_model_page(
        &mut self,
        revision: u64,
        offset: usize,
        last: bool,
        options: Vec<ModelOption>,
    ) {
        if self.model_catalog_revision != Some(revision) {
            return;
        }
        let Some(staged) = self.model_staging.as_mut() else {
            return;
        };
        if staged.len() != offset
            || options.is_empty()
            || offset.saturating_add(options.len()) > 65536
        {
            // 管道有序，缺片或重复表示本次目录不完整，不拼接到后一次更新。
            self.model_staging = None;
            return;
        }
        staged.extend(options);
        if last {
            if let Some(items) = self.model_staging.take() {
                self.replace_model_catalog(items);
            }
        }
    }

    fn replace_model_catalog(&mut self, options: Vec<ModelOption>) {
        self.model_options = options;
        if self
            .model_provider_filter
            .as_ref()
            .is_some_and(|id| !self.model_options.iter().any(|opt| &opt.provider_id == id))
        {
            self.model_provider_filter = None;
        }
        self.scroll_model_picker(0);
    }

    // 返回原目录索引，避免筛选后选中另一个供应商的同名模型。
    pub fn filtered_model_indices(&self) -> impl Iterator<Item = usize> + '_ {
        self.model_options
            .iter()
            .enumerate()
            .filter_map(|(idx, opt)| {
                let matches_provider = self
                    .model_provider_filter
                    .as_ref()
                    .is_none_or(|id| *id == opt.provider_id);
                (matches_provider && (!self.model_vision_only || opt.supports_vision_input))
                    .then_some(idx)
            })
    }

    pub fn cycle_model_provider(&mut self, delta: isize) {
        let mut seen = HashSet::new();
        let providers: Vec<_> = self
            .model_options
            .iter()
            .map(|m| &m.provider_id)
            .filter(|id| seen.insert(*id))
            .collect();
        let current = self
            .model_provider_filter
            .as_ref()
            .and_then(|id| providers.iter().position(|&p| p == id))
            .map_or(0, |i| i + 1);
        let next = (current as isize + delta).rem_euclid(providers.len() as isize + 1) as usize;
        self.model_provider_filter = next.checked_sub(1).map(|i| providers[i].clone());
        self.model_picker_scroll = 0;
    }

    pub fn toggle_model_vision(&mut self) {
        self.model_vision_only = !self.model_vision_only;
        self.model_picker_scroll = 0;
    }

    pub fn toggle_model_picker(&mut self) {
        self.model_picker_open = !self.model_picker_open;
        if self.model_picker_open {
            self.model_provider_filter = None;
            self.model_vision_only = false;
            let selected_idx = self.selected_model.as_ref().and_then(|sel| {
                self.model_options
                    .iter()
                    .position(|o| o.provider_id == sel.provider_id && o.model_id == sel.model_id)
            });
            let max_scroll = self.model_options.len().saturating_sub(VISIBLE_ROWS);
            self.model_picker_scroll = selected_idx
                .map(|idx| idx.saturating_sub(2).min(max_scroll))
                .unwrap_or(0);
        }
    }

    pub fn scroll_model_picker(&mut self, delta: isize) {
        let limit = self
            .filtered_model_indices()
            .count()
            .saturating_sub(VISIBLE_ROWS);
        self.model_picker_scroll = self
            .model_picker_scroll
            .saturating_add_signed(delta)
            .min(limit);
    }
}
