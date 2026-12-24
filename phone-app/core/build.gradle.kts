import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
        // Only Java 17 classes are visible, although the build runs on JDK 21.
        freeCompilerArgs.add("-Xjdk-release=17")
    }
}

// The exam content is data of its own, read from the resources by the app and by the tests. Another
// folder can be given for a test with large content: -PexamContent=build/exam-content.
val examContent = providers.gradleProperty("examContent").getOrElse("content")
sourceSets.main {
    resources.srcDir(rootProject.file(examContent))
    resources.include("exams/**/*.json")
}

// The count tests of the shipped content are skipped when another folder is given.
tasks.withType<Test>().configureEach {
    if (providers.gradleProperty("examContent").isPresent) systemProperty("examContent", examContent)
}

dependencies {
    api(libs.coroutines.core)
    implementation(libs.okhttp)
    implementation(libs.serialization.json)
    testImplementation(libs.junit)
    testImplementation(libs.coroutines.test)
}
