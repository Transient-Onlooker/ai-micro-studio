//! Shared validation for physical and explicitly simulated protocol sessions.
pub fn accept(
    token: &str,
    sequence: &mut u64,
    line: &str,
) -> Result<Option<serde_json::Value>, String> {
    let Some(raw) = line.strip_prefix("AMINPUT\t") else {
        return Ok(None);
    };
    let value: serde_json::Value = serde_json::from_str(raw).map_err(|_| "输入消息格式无效")?;
    if value["session"].as_str() != Some(token) {
        return Ok(None);
    }
    let next = sequence.checked_add(1).ok_or("设备输入序号溢出")?;
    if value["seq"].as_u64() != Some(next)
        || value["pressed"].as_bool().is_none()
        || value["id"].as_str().is_none()
    {
        return Err("设备输入序号丢失".into());
    }
    *sequence = next;
    Ok(Some(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ignores_wrong_sessions_and_rejects_gaps_without_advancing() {
        let mut seq = 0;
        assert!(accept(
            "a",
            &mut seq,
            "AMINPUT\t{\"session\":\"b\",\"seq\":1,\"pressed\":true,\"id\":\"K04\"}"
        )
        .unwrap()
        .is_none());
        assert!(accept(
            "a",
            &mut seq,
            "AMINPUT\t{\"session\":\"a\",\"seq\":2,\"pressed\":true,\"id\":\"K04\"}"
        )
        .is_err());
        assert_eq!(seq, 0);
        assert!(accept(
            "a",
            &mut seq,
            "AMINPUT\t{\"session\":\"a\",\"seq\":1,\"pressed\":true,\"id\":\"K04\"}"
        )
        .unwrap()
        .is_some());
        assert_eq!(seq, 1);
        assert!(accept(
            "a",
            &mut seq,
            "AMINPUT\t{\"session\":\"a\",\"seq\":1,\"pressed\":false,\"id\":\"K04\"}"
        )
        .is_err());
    }
}
