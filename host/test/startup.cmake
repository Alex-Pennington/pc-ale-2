foreach(file missing.conf malformed.conf)
    execute_process(COMMAND "${HOST}" --station "${CMAKE_CURRENT_LIST_DIR}/${file}"
        RESULT_VARIABLE result ERROR_VARIABLE error TIMEOUT 3)
    if(NOT result STREQUAL "1" OR NOT error MATCHES "Invalid station file.*${file}")
        message(FATAL_ERROR "Unexpected startup result for ${file} (${result}) ${error}")
    endif()
endforeach()
