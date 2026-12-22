//! Does the data folder outlive this container?
//!
//! The Docker image declares `/data` as a volume, so saving works even when nobody mounted one: Docker then
//! makes an anonymous volume that belongs to this one container, and the next deploy starts with an empty one.
//! Nothing looks wrong until the data is gone, so the server checks where the folder really lives.

use std::path::Path;

/// `true` when data written to `dir` is lost once this container is replaced. `false` when it is kept or unknown.
pub fn is_temporary(dir: &Path) -> bool {
    let dir = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    std::fs::read_to_string("/proc/self/mountinfo").is_ok_and(|m| temporary_in(&m, &dir))
}

/// Same, for the text of `/proc/self/mountinfo` (format: man 5 proc_pid_mountinfo).
fn temporary_in(mountinfo: &str, dir: &Path) -> bool {
    let mut best: Option<(usize, &str, &str)> = None; // (depth of the mount point, root, filesystem type)
    for line in mountinfo.lines() {
        let Some((left, right)) = line.split_once(" - ") else { continue };
        let mut fields = left.split(' ').skip(3);
        let (Some(root), Some(point)) = (fields.next(), fields.next()) else { continue };
        let point = point.replace("\\040", " ");
        if !dir.starts_with(&point) {
            continue;
        }
        let depth = Path::new(&point).components().count();
        // Later lines are mounted on top of earlier ones.
        if best.is_none_or(|(d, ..)| depth >= d) {
            best = Some((depth, root, right.split(' ').next().unwrap_or("")));
        }
    }
    best.is_some_and(|(_, root, fs)| matches!(fs, "overlay" | "tmpfs") || is_anonymous_volume(root))
}

/// `…/volumes/<64 hex digits>/_data`: a volume nobody named.
fn is_anonymous_volume(root: &str) -> bool {
    let mut parts = root.trim_end_matches('/').rsplit('/');
    parts.next() == Some("_data")
        && parts.next().is_some_and(|n| n.len() == 64 && n.bytes().all(|b| b.is_ascii_hexdigit()))
        && parts.next() == Some("volumes")
}

#[cfg(test)]
mod tests {
    use super::*;

    // Lines copied from containers of this image.
    const ROOT: &str = "109 76 0:48 / / rw,relatime - overlay overlay rw,lowerdir=/x\n";
    const PROC: &str = "111 109 0:56 / /proc rw,nosuid - proc proc rw\n";

    fn check(data_mount: &str) -> bool {
        temporary_in(&format!("{ROOT}{PROC}{data_mount}"), Path::new("/data"))
    }

    #[test]
    fn anonymous_volume_and_no_volume_are_temporary() {
        assert!(check(
            "127 109 254:0 /var/lib/docker/volumes/20d8efbacf1404275e1132ba9ef475ffb911bb7989cb37b9cf9f6323207e21ff/_data \
             /data rw,relatime master:1 - ext4 /dev/vda rw"
        ));
        assert!(check(""));
        assert!(check("127 109 0:62 / /data rw,nosuid - tmpfs tmpfs rw,mode=755"));
    }

    #[test]
    fn named_volumes_bind_mounts_and_plain_servers_are_kept() {
        assert!(!check(
            "127 109 254:0 /var/lib/docker/volumes/janimate-data/_data /data rw master:1 - ext4 /dev/vda rw"
        ));
        assert!(!check("127 109 254:0 /srv/janimate /data rw,relatime - ext4 /dev/vda rw"));
        // a mount for another folder does not count
        assert!(check("127 109 254:0 /srv/other /data2 rw,relatime - ext4 /dev/vda rw"));
        assert!(!temporary_in("22 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw", Path::new("/var/lib/janimate")));
        assert!(!temporary_in("", Path::new("/data")));
    }
}
