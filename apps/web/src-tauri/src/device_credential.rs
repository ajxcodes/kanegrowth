//! Real device-credential capability probe (Issue #59 / RC2).
//!
//! The web layer must not guess device-credential availability from the user agent. This command
//! reports whether the OS can authenticate the device owner with a device credential (screen lock /
//! PIN / pattern / passcode) or biometrics. It returns `false` on any error so the caller fails
//! closed to "unavailable".

/// Returns `true` only when the OS reports a device credential can be evaluated.
#[tauri::command]
pub fn device_credential_available() -> bool {
    #[cfg(target_os = "android")]
    {
        return android_device_credential_available().unwrap_or(false);
    }

    #[cfg(target_os = "ios")]
    {
        return ios_device_credential_available();
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        false
    }
}

#[cfg(target_os = "android")]
fn android_device_credential_available() -> Result<bool, String> {
    use jni::objects::{JObject, JValue};
    use jni::sys::jobject;
    use jni::JavaVM;

    let context = ndk_context::android_context();
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) }
        .map_err(|e| format!("could not access the Java VM: {e}"))?;
    let mut env = vm
        .attach_current_thread()
        .map_err(|e| format!("could not attach to the Java VM: {e}"))?;

    let activity = unsafe { JObject::from_raw(context.context() as jobject) };
    let service_name = env
        .new_string("keyguard")
        .map_err(|e| format!("could not allocate service name: {e}"))?;
    let keyguard = env
        .call_method(
            &activity,
            "getSystemService",
            "(Ljava/lang/String;)Ljava/lang/Object;",
            &[JValue::Object(&service_name)],
        )
        .and_then(|v| v.l())
        .map_err(|e| {
            let _ = env.exception_clear();
            format!("could not get KeyguardManager: {e}")
        })?;

    if keyguard.is_null() {
        return Ok(false);
    }

    let secure = env
        .call_method(&keyguard, "isDeviceSecure", "()Z", &[])
        .and_then(|v| v.z())
        .map_err(|e| {
            let _ = env.exception_clear();
            format!("could not call isDeviceSecure: {e}")
        })?;

    Ok(secure)
}

#[cfg(target_os = "ios")]
fn ios_device_credential_available() -> bool {
    use objc2_local_authentication::{LAContext, LAPolicy};

    let context = unsafe { LAContext::new() };
    unsafe { context.canEvaluatePolicy_error(LAPolicy::DeviceOwnerAuthentication) }.is_ok()
}
