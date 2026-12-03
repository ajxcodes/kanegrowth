package com.kanegrowth.app

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Issue #42: the Android Keystore half of the device secret store.
 *
 * The AES-256-GCM key is generated inside the AndroidKeyStore and never leaves it. Rust calls
 * [encrypt] / [decrypt] over JNI with the plaintext or envelope bytes; only ciphertext crosses the
 * boundary in the other direction. The alias is deliberately *not* user-authentication-bound: the
 * SQLCipher key must be readable at cold start to open the database, while biometrics remain a
 * separate UI gate.
 */
object KeystoreSecretStore {
    private const val ALIAS = "kanegrowth.secret-store.v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val VERSION: Byte = 1
    private const val IV_BYTES = 12
    private const val TAG_BITS = 128

    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = keyStore.getEntry(ALIAS, null)
        if (existing is KeyStore.SecretKeyEntry) {
            return existing.secretKey
        }

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .setUserAuthenticationRequired(false)
                .build()
        )
        return generator.generateKey()
    }

    @JvmStatic
    fun encrypt(plaintext: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val ciphertext = cipher.doFinal(plaintext)
        val iv = cipher.iv
        require(iv.size == IV_BYTES) { "unexpected GCM IV length" }
        return ByteArray(1 + IV_BYTES + ciphertext.size).also { envelope ->
            envelope[0] = VERSION
            System.arraycopy(iv, 0, envelope, 1, IV_BYTES)
            System.arraycopy(ciphertext, 0, envelope, 1 + IV_BYTES, ciphertext.size)
        }
    }

    @JvmStatic
    fun decrypt(envelope: ByteArray): ByteArray {
        require(envelope.size > 1 + IV_BYTES && envelope[0] == VERSION) {
            "unsupported secret envelope"
        }
        val iv = envelope.copyOfRange(1, 1 + IV_BYTES)
        val ciphertext = envelope.copyOfRange(1 + IV_BYTES, envelope.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, iv))
        return cipher.doFinal(ciphertext)
    }
}
