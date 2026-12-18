//! What the hub arranges for shoes before it starts any thread (spec 33):
//! shoes inherits both, so `main` does it first.

/// Enough for half a million proxied connections, and a kernel takes it
/// everywhere, which can't be said of "unlimited".
#[cfg(target_os = "linux")]
const OPEN_FILES: u64 = 1 << 20;

/// Raises the limit on open files as far as the process may. Docker 29 and
/// systemd both start a service with 1024, and each proxied connection takes
/// two. Best effort: a hub with a low limit is still a hub.
#[cfg(target_os = "linux")]
pub fn raise_open_files() {
    use nix::sys::resource::{Resource, getrlimit, setrlimit};
    let raised = getrlimit(Resource::RLIMIT_NOFILE).and_then(|(soft, hard)| {
        let most = hard.min(OPEN_FILES);
        if soft >= most {
            return Ok(());
        }
        setrlimit(Resource::RLIMIT_NOFILE, most, hard)
    });
    if let Err(e) = raised {
        eprintln!("signalbox: can't raise the limit on open files: {e}");
    }
}

/// Lets shoes use ports below 1024 where the hub may. A capability of the
/// hub's own reaches a child only from the ambient set; one given to shoes'
/// file instead is lost under `no-new-privileges`. Without the capability
/// (or with it there already, as under systemd) nothing changes.
///
/// It's set for the calling thread, and threads started later have it.
#[cfg(target_os = "linux")]
pub fn pass_on_low_ports() {
    use caps::{CapSet, Capability::CAP_NET_BIND_SERVICE as LOW_PORTS};
    if !caps::has_cap(None, CapSet::Permitted, LOW_PORTS).unwrap_or(false) {
        return;
    }
    let passed = caps::raise(None, CapSet::Inheritable, LOW_PORTS)
        .and_then(|()| caps::raise(None, CapSet::Ambient, LOW_PORTS));
    if let Err(e) = passed {
        eprintln!("signalbox: shoes may not be able to use ports below 1024: {e}");
    }
}

#[cfg(not(target_os = "linux"))]
pub fn raise_open_files() {}

#[cfg(not(target_os = "linux"))]
pub fn pass_on_low_ports() {}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use nix::sys::resource::{Resource, getrlimit};

    #[test]
    fn open_files_go_up_to_the_hard_limit() {
        super::raise_open_files();
        let (soft, hard) = getrlimit(Resource::RLIMIT_NOFILE).unwrap();
        assert!(soft >= hard.min(super::OPEN_FILES), "{soft} of {hard}");
    }
}
