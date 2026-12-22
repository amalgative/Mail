//! Lightweight single-instance IPC forwarding using only `std`.
//!
//! When a user clicks a `mailto:` or `amalgative-mail://` link (or opens a
//! `.ics` / `.eml` file) while Amalgative Mail is already running, the second
//! process forwards the validated action string to the running instance and
//! exits cleanly instead of launching a duplicate window.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

const MAX_ACTION_BYTES: usize = 2048;

#[cfg(unix)]
pub fn socket_path(data_dir: &Path) -> PathBuf {
    if let Ok(rt) = std::env::var("XDG_RUNTIME_DIR") {
        let trimmed = rt.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_dir() {
                return p.join("amalgative-mail.sock");
            }
        }
    }
    data_dir.join("amalgative-mail.sock")
}

#[cfg(unix)]
pub fn try_forward_to_running(data_dir: &Path, action: &str) -> bool {
    let path = socket_path(data_dir);
    try_forward_at(&path, action)
}

#[cfg(unix)]
fn try_forward_at(sock: &Path, action: &str) -> bool {
    use std::os::unix::net::UnixStream;
    let trimmed = action.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_ACTION_BYTES
        || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return false;
    }
    let Ok(mut stream) = UnixStream::connect(sock) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    if stream.write_all(format!("{trimmed}\n").as_bytes()).is_err() {
        return false;
    }
    let _ = stream.flush();
    let mut reply = String::new();
    let mut reader = BufReader::new(stream);
    reader.read_line(&mut reply).is_ok() && reply.trim() == "OK"
}

#[cfg(unix)]
pub fn start_listener<F>(data_dir: PathBuf, on_action: F)
where
    F: Fn(String) + Send + 'static,
{
    let sock = socket_path(&data_dir);
    let _ = start_listener_at(sock, on_action);
}

#[cfg(unix)]
fn start_listener_at<F>(sock: PathBuf, on_action: F) -> std::io::Result<()>
where
    F: Fn(String) + Send + 'static,
{
    use std::os::unix::net::UnixListener;
    if let Some(parent) = sock.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if sock.exists() {
        // Only remove stale sockets that nothing is listening on.
        if std::os::unix::net::UnixStream::connect(&sock).is_ok() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::AddrInUse,
                "another instance is already listening",
            ));
        }
        let _ = std::fs::remove_file(&sock);
    }
    let listener = UnixListener::bind(&sock)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = std::fs::set_permissions(&sock, std::fs::Permissions::from_mode(0o600));
    }
    let _ = std::thread::Builder::new()
        .name("lm-single-instance".into())
        .spawn(move || {
            for incoming in listener.incoming() {
                let Ok(mut stream) = incoming else {
                    continue;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
                let mut line = String::new();
                let read_ok = BufReader::new(&stream).read_line(&mut line).is_ok();
                if !read_ok {
                    continue;
                }
                let trimmed = line.trim().to_owned();
                if trimmed.is_empty()
                    || trimmed.len() > MAX_ACTION_BYTES
                    || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f)
                {
                    continue;
                }
                let _ = stream.write_all(b"OK\n");
                let _ = stream.flush();
                on_action(trimmed);
            }
        });
    Ok(())
}

#[cfg(not(unix))]
fn lock_file_path(data_dir: &Path) -> PathBuf {
    data_dir.join("instance.lock")
}

#[cfg(not(unix))]
pub fn try_forward_to_running(data_dir: &Path, action: &str) -> bool {
    use std::net::TcpStream;
    let trimmed = action.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_ACTION_BYTES
        || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return false;
    }
    let Ok(meta) = std::fs::read_to_string(lock_file_path(data_dir)) else {
        return false;
    };
    let mut parts = meta.trim().splitn(2, ':');
    let Some(port) = parts.next().and_then(|s| s.parse::<u16>().ok()) else {
        return false;
    };
    let Some(nonce) = parts.next().filter(|s| !s.is_empty()) else {
        return false;
    };
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    if stream
        .write_all(format!("{nonce} {trimmed}\n").as_bytes())
        .is_err()
    {
        return false;
    }
    let _ = stream.flush();
    let mut reply = String::new();
    BufReader::new(stream).read_line(&mut reply).is_ok() && reply.trim() == "OK"
}

#[cfg(not(unix))]
pub fn start_listener<F>(data_dir: PathBuf, on_action: F)
where
    F: Fn(String) + Send + 'static,
{
    use std::net::TcpListener;
    let Ok(listener) = TcpListener::bind("127.0.0.1:0") else {
        return;
    };
    let Ok(addr) = listener.local_addr() else {
        return;
    };
    let nonce = format!(
        "{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let _ = std::fs::create_dir_all(&data_dir);
    let _ = std::fs::write(
        lock_file_path(&data_dir),
        format!("{}:{nonce}", addr.port()),
    );
    let _ = std::thread::Builder::new()
        .name("lm-single-instance".into())
        .spawn(move || {
            for incoming in listener.incoming() {
                let Ok(mut stream) = incoming else {
                    continue;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
                let mut line = String::new();
                if BufReader::new(&stream).read_line(&mut line).is_err() {
                    continue;
                }
                let Some((got_nonce, rest)) = line.trim().split_once(' ') else {
                    continue;
                };
                if got_nonce != nonce {
                    continue;
                }
                let trimmed = rest.trim().to_owned();
                if trimmed.is_empty()
                    || trimmed.len() > MAX_ACTION_BYTES
                    || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f)
                {
                    continue;
                }
                let _ = stream.write_all(b"OK\n");
                let _ = stream.flush();
                on_action(trimmed);
            }
        });
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn forwards_action_over_local_socket_to_running_listener() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sock = dir.path().join("test-instance.sock");
        let (tx, rx) = mpsc::channel();
        start_listener_at(sock.clone(), move |msg| {
            let _ = tx.send(msg);
        })
        .expect("listen");

        let sent = try_forward_at(&sock, "amalgative-mail://open?messageId=abc@corp.test");
        assert!(sent, "running listener should accept action");

        let received = rx
            .recv_timeout(Duration::from_secs(2))
            .expect("action delivered");
        assert_eq!(received, "amalgative-mail://open?messageId=abc@corp.test");

        // Control chars must be refused.
        assert!(!try_forward_at(&sock, "mailto:bad\r\nheader"));
    }
}
