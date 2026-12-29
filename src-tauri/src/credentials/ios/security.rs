use super::{CredentialError, Items, Key};
use core_foundation::{
    base::{CFType, TCFType},
    boolean::CFBoolean,
    data::CFData,
    dictionary::CFDictionary,
    string::{CFString, CFStringRef},
};
use security_framework_sys::{
    access_control::kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    base::{errSecItemNotFound, errSecSuccess},
    item::{
        kSecAttrAccount, kSecAttrService, kSecAttrSynchronizable, kSecClass,
        kSecClassGenericPassword, kSecReturnAttributes, kSecReturnData, kSecValueData,
    },
    keychain_item::{SecItemAdd, SecItemCopyMatching, SecItemDelete, SecItemUpdate},
};
use std::ptr;

// security-framework-sys exposes the protection values but not this attribute key.
unsafe extern "C" {
    static kSecAttrAccessible: CFStringRef;
}

pub(super) struct Security;

fn query(key: &Key) -> Vec<(CFString, CFType)> {
    // All Security constants below are borrowed CFStrings with static lifetimes.
    unsafe {
        vec![
            (
                CFString::wrap_under_get_rule(kSecClass),
                CFString::wrap_under_get_rule(kSecClassGenericPassword).as_CFType(),
            ),
            (
                CFString::wrap_under_get_rule(kSecAttrService),
                CFString::new(&key.service).as_CFType(),
            ),
            (
                CFString::wrap_under_get_rule(kSecAttrAccount),
                CFString::new(&key.installation).as_CFType(),
            ),
            (
                CFString::wrap_under_get_rule(kSecAttrSynchronizable),
                CFBoolean::from(false).as_CFType(),
            ),
        ]
    }
}

fn success(status: i32) -> Result<(), CredentialError> {
    // errSecDecode from SecBase.h is missing in security-framework-sys.
    const DECODE: i32 = -26275;
    if status == DECODE {
        return Err(CredentialError::InvalidEntry);
    }
    if status == errSecSuccess {
        Ok(())
    } else {
        Err(CredentialError::StorageUnavailable)
    }
}

impl Items for Security {
    fn load(&self, key: &Key) -> Result<Option<Vec<u8>>, CredentialError> {
        let mut fields = query(key);
        // Request data as well as attributes. A locked item must fail even for an owner check.
        unsafe {
            for field in [kSecReturnAttributes, kSecReturnData] {
                fields.push((
                    CFString::wrap_under_get_rule(field),
                    CFBoolean::from(true).as_CFType(),
                ));
            }
        }
        let search = CFDictionary::from_CFType_pairs(&fields);
        let mut result = ptr::null();
        // CopyMatching returns a retained object on success. The search lives through the call.
        let status = unsafe { SecItemCopyMatching(search.as_concrete_TypeRef(), &mut result) };
        if status == errSecItemNotFound {
            return Ok(None);
        }
        success(status)?;
        if result.is_null() {
            return Err(CredentialError::InvalidEntry);
        }
        let item = unsafe { CFType::wrap_under_create_rule(result) }
            .downcast_into::<CFDictionary>()
            .ok_or(CredentialError::InvalidEntry)?;
        // Both result values are CF objects owned by the returned dictionary.
        let field = |key: CFStringRef| -> Result<CFType, CredentialError> {
            let value = item
                .find(key.cast::<std::ffi::c_void>())
                .ok_or(CredentialError::InvalidEntry)?;
            Ok(unsafe { CFType::wrap_under_get_rule(*value) })
        };
        let (protection, expected, data) = unsafe {
            (
                field(kSecAttrAccessible)?,
                CFString::wrap_under_get_rule(kSecAttrAccessibleWhenUnlockedThisDeviceOnly),
                field(kSecValueData)?,
            )
        };
        if protection != expected.as_CFType() {
            return Err(CredentialError::InvalidEntry);
        }
        let data = data
            .downcast_into::<CFData>()
            .filter(|d| !d.is_empty())
            .ok_or(CredentialError::InvalidEntry)?;
        Ok(Some(data.bytes().to_vec()))
    }

    fn store(&self, key: &Key, value: &[u8], replace: bool) -> Result<(), CredentialError> {
        let mut fields = query(key);
        // The data and accessibility are committed together. Never upsert after
        // a miss: a duplicate could be a hidden item belonging to a different user.
        let attributes = unsafe {
            [
                (
                    CFString::wrap_under_get_rule(kSecAttrAccessible),
                    CFString::wrap_under_get_rule(kSecAttrAccessibleWhenUnlockedThisDeviceOnly)
                        .as_CFType(),
                ),
                (
                    CFString::wrap_under_get_rule(kSecValueData),
                    CFData::from_buffer(value).as_CFType(),
                ),
            ]
        };
        if replace {
            let search = CFDictionary::from_CFType_pairs(&fields);
            let changes = CFDictionary::from_CFType_pairs(&attributes);
            // Both dictionaries retain their contents for this synchronous update.
            success(unsafe {
                SecItemUpdate(search.as_concrete_TypeRef(), changes.as_concrete_TypeRef())
            })
        } else {
            fields.extend(attributes);
            let item = CFDictionary::from_CFType_pairs(&fields);
            // No result object requested.
            success(unsafe { SecItemAdd(item.as_concrete_TypeRef(), ptr::null_mut()) })
        }
    }

    fn delete(&self, key: &Key) -> Result<(), CredentialError> {
        let search = CFDictionary::from_CFType_pairs(&query(key));
        // The search is scoped to the same single app/installation item as load.
        success(unsafe { SecItemDelete(search.as_concrete_TypeRef()) })
    }
}

#[cfg(all(target_env = "sim", feature = "ios-keychain-check"))]
pub(super) fn set_test_protection(key: &Key, device_only: bool) -> Result<(), CredentialError> {
    use security_framework_sys::access_control::kSecAttrAccessibleWhenUnlocked;

    let search = CFDictionary::from_CFType_pairs(&query(key));
    // Switch only the protection class. The synthetic password remains well formed.
    let change = unsafe {
        let class = if device_only {
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        } else {
            kSecAttrAccessibleWhenUnlocked
        };
        CFDictionary::from_CFType_pairs(&[(
            CFString::wrap_under_get_rule(kSecAttrAccessible),
            CFString::wrap_under_get_rule(class),
        )])
    };
    // Both dictionaries retain their contents for the call.
    success(unsafe { SecItemUpdate(search.as_concrete_TypeRef(), change.as_concrete_TypeRef()) })
}

// History must not migrate without its ThisDeviceOnly credential. Mark the
// profile directory before SQLite creates the database and its sidecars.
pub(super) fn exclude_from_backup(root: &std::path::Path) -> Result<(), CredentialError> {
    use CredentialError::HistoryStorageUnavailable as Unavailable;
    use core_foundation::{
        array::CFArray,
        url::{CFURL, CFURLCopyResourcePropertiesForKeys, CFURLSetResourcePropertyForKey},
    };
    // The binding requires mac_os_10_8_features. iOS exports this key since 5.1.
    unsafe extern "C" {
        static kCFURLIsExcludedFromBackupKey: CFStringRef;
    }
    std::fs::create_dir_all(root).map_err(|_| Unavailable)?;
    let directory = || CFURL::from_path(root, true).ok_or(Unavailable);
    let url = directory()?;
    // The exported constant is a permanent CFString. All arguments remain
    // alive for the synchronous calls. Errors are reported by return value.
    let key = unsafe { CFString::wrap_under_get_rule(kCFURLIsExcludedFromBackupKey) };
    let flag = CFBoolean::true_value();
    let set = unsafe {
        CFURLSetResourcePropertyForKey(
            url.as_concrete_TypeRef(),
            key.as_concrete_TypeRef(),
            flag.as_CFTypeRef(),
            ptr::null_mut(),
        )
    };
    if set == 0 {
        return Err(Unavailable);
    }
    // A successful set may ignore unsupported properties. Read from a fresh URL.
    let keys = CFArray::from_CFTypes(std::slice::from_ref(&key));
    let fresh = directory()?;
    let raw = unsafe {
        CFURLCopyResourcePropertiesForKeys(
            fresh.as_concrete_TypeRef(),
            keys.as_concrete_TypeRef(),
            ptr::null_mut(),
        )
    };
    if raw.is_null() {
        return Err(Unavailable);
    }
    // Copy returns a retained dictionary, which owns the property value.
    let values: CFDictionary = unsafe { CFDictionary::wrap_under_create_rule(raw) };
    let value = values.find(key.as_CFTypeRef()).ok_or(Unavailable)?;
    if unsafe { CFType::wrap_under_get_rule(*value) } != flag.as_CFType() {
        return Err(Unavailable);
    }
    Ok(())
}
