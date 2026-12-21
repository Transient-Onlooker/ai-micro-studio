//! 兼容旧测试标签。产品版本与传输协议、发布目录名称相互独立。
use semver::Version;

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Rank(u64, u64, u64, Stage);

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Stage {
    // 同一次构建迁移到 beta 标签只升级一次。更高序号始终优先。
    Test(u64, bool),
    Stable,
}

fn rank(v: &Version, firmware: bool) -> Option<Rank> {
    let tag = v.pre.as_str();
    let stage = if tag.is_empty() || (firmware && tag == "unified") {
        Stage::Stable
    } else {
        let old = if firmware { "unified-dev." } else { "unified." };
        let count = tag
            .strip_prefix("beta.")
            .or_else(|| tag.strip_prefix(old))?;
        if !count.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        Stage::Test(count.parse().ok()?, tag.starts_with("beta."))
    };
    Some(Rank(v.major, v.minor, v.patch, stage))
}

pub fn newer_app(current: &Version, next: &Version) -> bool {
    matches!((rank(current,false),rank(next,false)),(Some(a),Some(b)) if b>a)
}

fn firmware_rank(s: &str) -> Option<Rank> {
    let v = Version::parse(s).ok()?;
    if !v.build.is_empty() {
        return None;
    }
    rank(&v, true)
}

pub fn layered_firmware(s: &str) -> bool {
    matches!(firmware_rank(s),Some(Rank(a,b,c,_)) if (a,b,c)>=(0,3,0))
}

pub fn newer_firmware(target: &str, current: &str) -> bool {
    let old = current
        .strip_suffix("-ai-micro-agent")
        .or_else(|| current.strip_suffix("-ai-micro-idf-nimble"))
        .unwrap_or(current);
    matches!((firmware_rank(old),firmware_rank(target)),(Some(a),Some(b)) if b>a)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transition_is_monotone() {
        let app =
            |a: &str, b: &str| newer_app(&Version::parse(a).unwrap(), &Version::parse(b).unwrap());
        for (a, b) in [
            ("0.2.108", "0.3.0-beta.16"),
            ("0.3.0-unified.15", "0.3.0-beta.16"),
            ("0.3.0-unified.16", "0.3.0-beta.16"),
            ("0.3.0-beta.9", "0.3.0-beta.10"),
            ("0.3.0-beta.16", "0.3.0"),
        ] {
            assert!(app(a, b));
            assert!(!app(b, a));
            assert!(!app(b, b));
        }
        assert!(!app("0.3.0-unified.17", "0.3.0-beta.16"));
        for (a, b) in [
            ("0.3.0-unified-dev.7", "0.3.0-beta.7"),
            ("0.3.0-beta.7", "0.3.0-beta.10"),
            ("0.3.0-beta.7", "0.3.0"),
            ("0.3.0-unified", "0.3.1"),
        ] {
            assert!(newer_firmware(b, a));
            assert!(!newer_firmware(a, b));
            assert!(!newer_firmware(b, b));
        }
        assert!(!newer_firmware("0.3.0-beta.7", "0.3.0-unified-dev.8"));
        assert!(!newer_firmware("0.3.0", "0.3.0-unified"));
        for bad in [
            "0.3.0-beta.foo",
            "0.3.0-beta.07",
            "0.3.0-beta.1-mic",
            "0.3.0-unified.16",
            "0.3.0+mic",
            "0.2.19",
        ] {
            assert!(!layered_firmware(bad));
        }
    }
}
