# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# ── 오독오독 (2026-12-10 R8 활성화) ──
# 충돌 보고에서 줄 번호를 볼 수 있게 (난독화 해제용 매핑은 AAB에 자동 포함됨)
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod

# Capacitor 브리지와 플러그인: 웹(JS)에서 이름으로 호출하므로 통째로 보존
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.plugins.** { *; }
-keep class io.capawesome.capacitorjs.** { *; }
-keep class com.odok.app.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# 로그인 플러그인이 안 쓰는 페이스북 로그인 코드를 참조함 (앱은 구글 로그인만 사용) → 경고 무시
-dontwarn com.facebook.**
