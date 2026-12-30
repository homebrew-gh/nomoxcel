plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.serialization")
    id("org.jetbrains.kotlin.plugin.compose")
}
android {
    namespace = "io.nomoxcel.utxo"
    compileSdk = 35
    defaultConfig {
        applicationId = "io.nomoxcel.utxo"
        minSdk = 26
        targetSdk = 35
        versionCode = 5
        versionName = "1.2.0"
    }
    signingConfigs {
        create("debugStable") {
            storeFile = file("debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
        // Published releases: .github/workflows/release.yml sets these from the repository's secrets.
        System.getenv("NOMOXCEL_RELEASE_STORE_FILE")?.let { path ->
            create("published") {
                storeFile = file(path)
                storePassword = System.getenv("NOMOXCEL_RELEASE_STORE_PASSWORD")
                keyAlias = System.getenv("NOMOXCEL_RELEASE_KEY_ALIAS")
                keyPassword = System.getenv("NOMOXCEL_RELEASE_KEY_PASSWORD")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            if (file("debug.keystore").exists()) {
                signingConfig = signingConfigs.getByName("debugStable")
            }
        }
        release {
            isMinifyEnabled = false
            // Real phones only: the emulators' libraries stay in the debug build.
            ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            signingConfig = signingConfigs.findByName("published")
                ?: signingConfigs.getByName("debugStable").takeIf { file("debug.keystore").exists() }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
        // The tests start a real server and read the shared vectors, so a saved result isn't reused after either changes.
        unitTests.all {
            it.inputs.files(rootProject.fileTree("../../server/src"), rootProject.file("../../server/Cargo.lock"), rootProject.fileTree("../../docs/vectors"))
                .withPathSensitivity(PathSensitivity.RELATIVE)
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}
dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation(platform("androidx.compose:compose-bom:2025.05.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.navigation:navigation-compose:2.7.7")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    // Scanning the server's address. ZXing reads the picture on the phone and reports nothing.
    implementation("androidx.camera:camera-camera2:1.4.2")
    implementation("androidx.camera:camera-lifecycle:1.4.2")
    implementation("androidx.camera:camera-view:1.4.2")
    implementation("com.google.zxing:core:3.5.3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.6.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")
    implementation("org.bouncycastle:bcprov-jdk18on:1.78.1")
    implementation("fr.acinq.secp256k1:secp256k1-kmp:0.15.0")
    implementation("fr.acinq.secp256k1:secp256k1-kmp-jni-android:0.15.0")
    testImplementation("junit:junit:4.13.2")
    // The same library as above, for the computer the tests run on.
    testImplementation("fr.acinq.secp256k1:secp256k1-kmp-jni-jvm:0.15.0")
}
