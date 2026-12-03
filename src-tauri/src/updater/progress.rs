//! 下载进度事件节流：百分比变化 + 最小间隔双条件，避免 IPC 被分块回调淹没。
//!
//! 100% 必须送达（完成态不能被间隔吃掉）；总量未知时退化为纯时间节流。

use std::time::{Duration, Instant};

/// 进度节流器。持有上一次发出事件的时间与百分比，跨分块调用复用。
#[derive(Debug, Clone)]
pub struct ProgressThrottle {
    min_interval: Duration,
    last_emit: Option<Instant>,
    last_percent: Option<u8>,
}

impl ProgressThrottle {
    /// 以最小发出间隔构造。
    #[must_use]
    pub const fn new(min_interval: Duration) -> Self {
        Self {
            min_interval,
            last_emit: None,
            last_percent: None,
        }
    }

    /// 判断本次进度是否应发出事件；返回 `true` 时内部状态同步推进。
    pub fn should_emit(&mut self, downloaded: u64, total: Option<u64>, now: Instant) -> bool {
        let percent = total
            .filter(|total| *total > 0)
            .map(|total| u8::try_from(downloaded.min(total) * 100 / total).unwrap_or(100));
        let due = self
            .last_emit
            .is_none_or(|last| now.duration_since(last) >= self.min_interval);
        let changed = percent != self.last_percent;
        let emit = match percent {
            Some(100) => changed,
            Some(_) => changed && due,
            None => due,
        };
        if emit {
            self.last_emit = Some(now);
            self.last_percent = percent;
        }
        emit
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GAP: Duration = Duration::from_millis(150);

    #[test]
    fn first_chunk_emits_and_same_percent_does_not() {
        let mut throttle = ProgressThrottle::new(GAP);
        let t0 = Instant::now();
        assert!(throttle.should_emit(1, Some(100), t0));
        assert!(!throttle.should_emit(1, Some(100), t0 + GAP));
    }

    #[test]
    fn respects_min_interval() {
        let mut throttle = ProgressThrottle::new(GAP);
        let t0 = Instant::now();
        assert!(throttle.should_emit(1, Some(100), t0));
        assert!(!throttle.should_emit(2, Some(100), t0 + Duration::from_millis(10)));
        assert!(throttle.should_emit(3, Some(100), t0 + GAP));
    }

    #[test]
    fn completion_always_emits_once() {
        let mut throttle = ProgressThrottle::new(GAP);
        let t0 = Instant::now();
        assert!(throttle.should_emit(50, Some(100), t0));
        assert!(throttle.should_emit(100, Some(100), t0));
        assert!(!throttle.should_emit(100, Some(100), t0 + GAP));
    }

    #[test]
    fn unknown_total_throttles_by_time() {
        let mut throttle = ProgressThrottle::new(GAP);
        let t0 = Instant::now();
        assert!(throttle.should_emit(1, None, t0));
        assert!(!throttle.should_emit(2, None, t0));
        assert!(throttle.should_emit(3, None, t0 + GAP));
    }

    #[test]
    fn zero_total_is_treated_as_unknown() {
        let mut throttle = ProgressThrottle::new(GAP);
        let t0 = Instant::now();
        assert!(throttle.should_emit(1, Some(0), t0));
        assert!(!throttle.should_emit(2, Some(0), t0));
    }
}
