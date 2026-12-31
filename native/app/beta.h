// What the app says while it is a beta (core::build().beta). The Electron app has no such words: it is not one.
#pragma once

namespace app::beta {

constexpr char kPill[] = "Beta";
constexpr char kTitle[] = "You are using the beta of the native app";
constexpr char kNote[] = "It is new and has run on few PCs so far. The standard Super Ultra app can stay installed: both "
    "use the same models, chats and documents, so nothing is downloaded twice, and removing one leaves the other alone.";
constexpr char kUpdates[] = "New beta versions come by themselves. When the beta ends, you get the finished version the "
    "same way.";
constexpr char kReport[] = "Report a problem";

}  // namespace app::beta
