//! Android Keystore-backed [`SecretCodec`].
//!
//! The Keystore key is created and used only inside Kotlin (`KeystoreSecretStore`); Rust passes
//! plaintext over JNI and receives ciphertext, or vice versa. The key has no export API and never
//! enters the Rust process. The class is resolved through the activity's `ClassLoader` rather than
//! a bare JNI class lookup, because `db_open` may run on a native-attached thread where the system
//! class loader cannot see application classes.
//!
//! Every failure — context missing, VM attach failure, a Java exception, a Keystore error — is
//! mapped to a `KEYCHAIN_UNAVAILABLE`-tagged error so the database path fails closed instead of
//! inventing a replacement key.

use jni::objects::{JByteArray, JClass, JObject, JValue};
use jni::sys::jobject;
use jni::JavaVM;

use crate::file_secret_store::SecretCodec;

/// The Kotlin object that owns the Keystore alias and AES/GCM envelope.
const BRIDGE_CLASS: &str = "com.kanegrowth.app.KeystoreSecretStore";

/// Error tag shared with `db_key.rs`; the frontend treats it as a transient, non-destructive
/// secure-store failure.
const TAG: &str = "KEYCHAIN_UNAVAILABLE";

/// Calls the Kotlin `KeystoreSecretStore` object. The Android key never leaves the Keystore.
pub struct AndroidKeystoreCodec;

impl AndroidKeystoreCodec {
    pub fn new() -> Self {
        Self
    }

    fn call(&self, method: &str, input: &[u8]) -> Result<Vec<u8>, String> {
        let context = ndk_context::android_context();
        let vm = unsafe { JavaVM::from_raw(context.vm().cast()) }
            .map_err(|e| format!("{TAG}: could not access the Java VM: {e}"))?;
        let mut env = vm
            .attach_current_thread()
            .map_err(|e| format!("{TAG}: could not attach to the Java VM: {e}"))?;

        let activity = unsafe { JObject::from_raw(context.context() as jobject) };
        let loader = match env
            .call_method(
                &activity,
                "getClassLoader",
                "()Ljava/lang/ClassLoader;",
                &[],
            )
            .and_then(|value| value.l())
        {
            Ok(loader) => loader,
            Err(e) => {
                return fail(
                    &mut env,
                    format!("could not read the app class loader: {e}"),
                )
            }
        };

        let class_name = match env.new_string(BRIDGE_CLASS) {
            Ok(name) => name,
            Err(e) => {
                return fail(
                    &mut env,
                    format!("could not allocate the bridge class name: {e}"),
                )
            }
        };
        let class = match env
            .call_method(
                &loader,
                "loadClass",
                "(Ljava/lang/String;)Ljava/lang/Class;",
                &[JValue::Object(&class_name)],
            )
            .and_then(|value| value.l())
        {
            Ok(class) => JClass::from(class),
            Err(e) => {
                return fail(
                    &mut env,
                    format!("could not load {BRIDGE_CLASS} through the app class loader: {e}"),
                )
            }
        };

        let input_array = match env.byte_array_from_slice(input) {
            Ok(array) => array,
            Err(e) => {
                return fail(
                    &mut env,
                    format!("could not copy the payload into the JVM: {e}"),
                )
            }
        };

        let result = env
            .call_static_method(&class, method, "([B)[B", &[JValue::Object(&input_array)])
            .and_then(|value| value.l());
        let output = match result {
            Ok(output) => output,
            Err(e) => return fail(&mut env, format!("Keystore {method} failed: {e}")),
        };

        env.convert_byte_array(JByteArray::from(output))
            .map_err(|e| format!("{TAG}: could not copy the Keystore result out of the JVM: {e}"))
    }
}

impl Default for AndroidKeystoreCodec {
    fn default() -> Self {
        Self::new()
    }
}

impl SecretCodec for AndroidKeystoreCodec {
    fn encrypt(&self, plaintext: &[u8]) -> Result<Vec<u8>, String> {
        self.call("encrypt", plaintext)
    }

    fn decrypt(&self, ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        self.call("decrypt", ciphertext)
    }
}

/// Clears a pending Java exception before returning the tagged error, so a later JNI call on the
/// same thread is not poisoned by the failed one.
fn fail(env: &mut jni::JNIEnv, message: String) -> Result<Vec<u8>, String> {
    let _ = env.exception_clear();
    Err(format!("{TAG}: {message}"))
}
