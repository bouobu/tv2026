plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
}

// The published version ("0.40.0", the Git tag without its "v"): `-PappVersion=…`, given by
// the release workflow. Without it this is a local build, older than every published version.
val publishedVersion: String? = (findProperty("appVersion") as String?)?.takeIf { it.isNotBlank() }
val appVersion: String = publishedVersion ?: "0.1.0"
val appVersionParts: List<Int> = Regex("""(\d{1,3})\.(\d{1,3})\.(\d{1,3})""").matchEntire(appVersion)
    ?.groupValues?.drop(1)?.map(String::toInt)
    ?: throw GradleException("appVersion must be MAJOR.MINOR.PATCH (each under 1000), got '$appVersion'")

// The publishing key, from the environment (never in the repository). Without it, release
// APKs stay unsigned as before and the other build types keep the debug key.
val releaseKeystore: String? = System.getenv("TV2026_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }

android {
    namespace = "io.tv2026.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "io.tv2026.android"
        minSdk = 26
        targetSdk = 35
        // 0.40.0 → 40000: grows with every published version, which Android requires of an update.
        // A local build keeps the code it always had (1): Android refuses a lower code over a higher
        // one, so a build of any branch still installs over a build of any other.
        versionCode =
            if (publishedVersion == null) 1
            else appVersionParts[0] * 1_000_000 + appVersionParts[1] * 1_000 + appVersionParts[2]
        versionName = appVersion
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Signed with the publishing key: only then can a published APK install over this one.
        buildConfigField("boolean", "OFFICIAL", "false")
    }
    // Migration tests (androidTest) read the exported schemas.
    sourceSets { getByName("androidTest").assets.srcDir("$projectDir/schemas") }

    signingConfigs {
        if (releaseKeystore != null) create("release") {
            storeFile = file(releaseKeystore)
            storePassword = System.getenv("TV2026_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("TV2026_KEY_ALIAS")
            keyPassword = System.getenv("TV2026_KEY_PASSWORD")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (releaseKeystore != null) {
                signingConfig = signingConfigs.getByName("release")
                buildConfigField("boolean", "OFFICIAL", "true")
            }
        }
        // For sideloading on the phone / TV box: like debug (same key, so it installs over it
        // and keeps the data) but not debuggable, so ART fully optimises the code. A debuggable
        // build ran the 200k-title catalogue refresh many times slower on the 32-bit box.
        create("fast") {
            initWith(getByName("debug"))
            isDebuggable = false
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += listOf("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions { unitTests.isReturnDefaultValues = true }

    // libVLC ships ~25-50 MB of native code per CPU type: one APK per ABI,
    // plus a universal APK (simplest to sideload; also covers TV boxes that
    // run a 32-bit Android on a 64-bit chip).
    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a", "armeabi-v7a", "x86_64", "x86")
            isUniversalApk = true
        }
    }
}

ksp {
    arg("room.schemaLocation", "$projectDir/schemas")
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.navigation.compose)
    implementation(libs.room.runtime)
    implementation(libs.room.ktx)
    implementation(libs.room.paging)
    ksp(libs.room.compiler)
    androidTestImplementation(libs.room.testing)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.junit)
    implementation(libs.paging.runtime)
    implementation(libs.paging.compose)
    implementation(libs.okhttp)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.coil.compose)
    implementation(libs.libvlc)
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.exoplayer.hls)
    implementation(libs.media3.ui)
    debugImplementation(libs.compose.ui.tooling)

    testImplementation(libs.junit)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.kotlinx.coroutines.test)
}
