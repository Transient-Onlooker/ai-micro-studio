use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Preview {
    current: Option<(String, u64, u8, Instant)>,
}
impl Preview {
    pub fn update(&mut self, owner: &str, revision: u64, value: Option<u8>, now: Instant) {
        if let Some(value) = value {
            self.current = Some((owner.to_owned(), revision, value, now));
        } else if self.current.as_ref().is_some_and(|p| p.0 == owner) {
            self.current = None;
        }
    }
    pub fn clear(&mut self) { self.current = None; }
    pub fn target(&self, revision: u64, saved: u8, now: Instant) -> u8 {
        self.current.as_ref().filter(|p| p.1 == revision && now.duration_since(p.3) < Duration::from_secs(3))
            .map_or(saved, |p| p.2)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_latest_cancel_expiry_and_revision() {
        let now = Instant::now(); let mut p = Preview::default();
        p.update("one", 4, Some(10), now); p.update("one", 4, Some(33), now);
        assert_eq!(p.target(4,70,now),33);
        assert_eq!(p.target(5,80,now),80);
        assert_eq!(p.target(4,70,now+Duration::from_secs(3)),70);
        p.update("two",4,Some(0),now); p.update("one",4,None,now);
        assert_eq!(p.target(4,70,now),0);
        p.update("two",4,None,now); assert_eq!(p.target(4,70,now),70);
        p.update("two",4,Some(100),now); p.clear(); assert_eq!(p.target(4,70,now),70);
    }
}
