use std::{sync::mpsc, time::{Duration, Instant}};

pub struct Request {
    pub owner: String,
    pub revision: u64,
    pub payload: String,
    pub created: Instant,
    pub reply: mpsc::Sender<Result<(), String>>,
}
#[derive(Default)]
pub struct Preview { pending: Option<Request> }
impl Preview {
    pub fn push(&mut self, request: Request) {
        self.clear();
        self.pending = Some(request);
    }
    pub fn clear(&mut self) {
        if let Some(p) = self.pending.take() { let _ = p.reply.send(Err("预览已取消".into())); }
    }
    pub fn cancel(&mut self, owner: &str) {
        if self.pending.as_ref().is_some_and(|p| p.owner == owner) { self.clear(); }
    }
    pub fn take(&mut self, revision: u64, now: Instant) -> Option<Request> {
        let p = self.pending.take()?;
        if p.revision != revision || now.duration_since(p.created) >= Duration::from_millis(600) {
            let _ = p.reply.send(Err("预览已过期，请重新勾选".into()));
            None
        } else { Some(p) }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn once_cancel_revision_and_expiry() {
        let now = Instant::now(); let mut q = Preview::default();
        let push = |q: &mut Preview, owner: &str| {
            let (tx,rx)=mpsc::channel();
            q.push(Request { owner: owner.into(), revision: 1, payload: "1:1:0:50".into(), created: now, reply: tx }); rx
        };
        let first=push(&mut q,"one"); let _second=push(&mut q,"two");
        assert!(first.recv().unwrap().is_err()); q.cancel("one");
        assert!(q.take(1,now).is_some()); assert!(q.take(1,now).is_none());
        let rx=push(&mut q,"one"); q.cancel("one"); assert!(rx.recv().unwrap().is_err());
        let rx=push(&mut q,"one"); assert!(q.take(2,now).is_none()); assert!(rx.recv().unwrap().is_err());
        let rx=push(&mut q,"one"); assert!(q.take(1,now+Duration::from_millis(600)).is_none()); assert!(rx.recv().unwrap().is_err());
        let rx=push(&mut q,"one"); q.clear(); assert!(rx.recv().unwrap().is_err());
    }
}
