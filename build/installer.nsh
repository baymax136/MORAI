!ifndef BUILD_UNINSTALLER
  !define MUI_CUSTOMFUNCTION_GUIINIT MoraiLayoutFooter
  !macro customHeader
    Function MoraiLayoutFooter
      System::Store "S"

      # Convert the extra width and height from dialog units using the native font.
      System::Call '*(i 0, i 0, i 22, i 4) p.r0'
      System::Call 'user32::MapDialogRect(p $HWNDPARENT, p r0) i.r3'
      System::Call '*$0(i, i, i.r1, i.r2)'
      System::Free $0

      ${If} $3 != 0
        # Keep the right edge of Next in place and give its UAC shield more room.
        GetDlgItem $0 $HWNDPARENT 1
        StrCpy $3 $1
        StrCpy $4 $1
        Call MoraiResizeFooterButton

        # Shift Back by the same amount to preserve its gap to Next.
        GetDlgItem $0 $HWNDPARENT 3
        StrCpy $4 0
        Call MoraiResizeFooterButton

        # Keep Cancel aligned with the taller buttons and anchored on the right.
        GetDlgItem $0 $HWNDPARENT 2
        StrCpy $3 0
        Call MoraiResizeFooterButton
      ${EndIf}

      System::Store "L"
    FunctionEnd

    Function MoraiResizeFooterButton
      # $0 = button, $2 = extra height, $3 = shift left, $4 = extra width.
      System::Call 'user32::GetWindowRect(p r0, @r5) i.r9'
      ${If} $9 != 0
        System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p r5, i 2)'
        System::Call '*$5(i.r6, i.r7, i.r8, i.r9)'
        IntOp $8 $8 - $6
        IntOp $8 $8 + $4
        IntOp $9 $9 - $7
        IntOp $9 $9 + $2
        IntOp $6 $6 - $3
        IntOp $7 $7 - $2
        System::Call 'user32::MoveWindow(p r0, i r6, i r7, i r8, i r9, i 1)'
      ${EndIf}
    FunctionEnd
  !macroend
!endif
